import assert from 'node:assert/strict';
import fs, {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { guardEdits, readEditText } from '../src/edit-atomic.mjs';

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-edits-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'checkout');
  mkdirSync(join(root, 'src'), { recursive: true });
  const file = (rel) => join(root, rel);
  const write = (rel, value) => writeFileSync(file(rel), value);
  const read = (rel) => readFileSync(file(rel), 'utf8');
  write('src/a.ts', 'old');
  write('src/b.ts', 'previous');
  return { root, base, file, write, read, guard: (edits) => guardEdits(root, edits) };
}

const replace = () => ({ path: 'src/a.ts', before: 'old', after: 'updated' });
const create = { path: 'src/new/lib/file.ts', before: null, after: 'new' };
const remove = { path: 'src/b.ts', before: 'previous', after: null };

test('a batch keeps originals until commit, stages beside each target, and preserves mode and UTF-8', (t) => {
  const { root, file, read, guard } = fixture(t);
  const beforeStat = statSync(file('src/a.ts'));
  chmodSync(file('src/a.ts'), 0o751);
  const change = { ...replace(), after: '\uFEFFconst value = "€";\r\n' };
  const tx = guard([change, remove, create]);
  change.after = 'mutated after validation';
  assert.equal(existsSync(file('src/new')), false);
  let checked = 0;
  tx.commit((created) => {
    checked++;
    assert.deepEqual(created, [file('src/new'), file('src/new/lib')]);
    assert.equal(read('src/a.ts'), 'old');
    assert.equal(read('src/b.ts'), 'previous');
    assert.equal(existsSync(file(create.path)), false);
    assert.equal(readdirSync(file('src/new/lib')).length, 1);
  });
  assert.equal(checked, 1);
  assert.equal(readEditText(root, 'src/a.ts'), '\uFEFFconst value = "€";\r\n');
  assert.notEqual(statSync(file('src/a.ts')).ino, beforeStat.ino);
  assert.equal(statSync(file('src/a.ts')).mode & 0o777, 0o751);
  assert.equal(readEditText(root, remove.path), null);
  assert.equal(read(create.path), 'new');
  assert.equal(statSync(file(create.path)).mode & 0o077, 0);
  assert.deepEqual(readdirSync(file('src')).sort(), ['a.ts', 'new']);
  assert.throws(() => tx.commit(), { code: 'STALE' });
});

test('stale file bytes, identity, mode or directory identity block a batch before publication', (t) => {
  const { file, guard, write, read } = fixture(t);
  assert.throws(() => guard([{ ...replace(), before: 'other' }]), { code: 'STALE' });
  for (const change of [
    () => write('src/a.ts', 'new'),
    () => {
      renameSync(file('src/a.ts'), file('moved'));
      write('src/a.ts', 'old');
    },
    () => chmodSync(file('src/a.ts'), 0o711),
    () => {
      renameSync(file('src'), file('away'));
      mkdirSync(file('src'));
      renameSync(file('away/a.ts'), file('src/a.ts'));
    },
  ]) {
    const tx = guard([create, replace()]);
    change();
    assert.throws(() => tx.commit(), { code: 'STALE' });
    assert.equal(existsSync(file('src/new')), false);
    assert.notEqual(read('src/a.ts'), 'updated');
    write('src/a.ts', 'old');
  }
});

test('reject unsafe paths, duplicates, binary and malformed text', (t) => {
  const { root, file, guard, write } = fixture(t);
  for (const path of [
    file('src/a.ts'),
    '../outside',
    'src/../a',
    'src//a',
    'src/./a',
    'C:\\boot',
    '.git/config',
    'src/.GiT/logs/HEAD',
    '.env.local',
    '.aws/credentials',
    '.npmrc',
    'secrets.yaml',
    'src/key.pem',
    'release/claim-ledger.json',
    'vendor/VENDOR.sha256',
  ]) {
    assert.throws(() => readEditText(root, path), { code: 'UNSAFE_PATH' });
    assert.throws(() => guard([{ ...create, path }]), { code: 'UNSAFE_PATH' });
  }
  assert.throws(() => guard([replace(), replace()]), { code: 'INVALID_EDIT' });
  assert.throws(() => guard([]), { code: 'INVALID_EDIT' });
  assert.throws(() => guard([{ ...replace(), after: '\ud800' }]), { code: 'BINARY_FILE' });
  for (const value of [Buffer.from([0xff]), Buffer.from('one\0two')]) {
    write('src/binary.ts', value);
    assert.throws(() => readEditText(root, 'src/binary.ts'), { code: 'BINARY_FILE' });
  }
});

test('symlinks, dangling links, shared inodes and checkout swaps never redirect edits', (t) => {
  const { base, root, file, guard, read } = fixture(t);
  const outside = join(base, 'outside');
  mkdirSync(outside);
  const alias = join(base, 'alias');
  symlinkSync(outside, alias, 'dir');
  assert.throws(() => guardEdits(alias, [create]), { code: 'UNSAFE_PATH' });
  assert.throws(() => readEditText(alias, 'missing'), { code: 'UNSAFE_PATH' });
  symlinkSync(outside, file('external'), 'dir');
  symlinkSync(file('src'), file('internal'), 'dir');
  symlinkSync(join(outside, 'missing'), file('dangling'));
  for (const path of ['external/new.ts', 'internal/a.ts', 'dangling']) {
    assert.throws(() => guard([{ ...create, path }]), { code: 'UNSAFE_PATH' });
  }
  const before = guard([replace()]);
  linkSync(file('src/a.ts'), join(outside, 'shared'));
  assert.throws(() => guard([replace()]), { code: 'UNSAFE_PATH' });
  assert.throws(() => before.commit(), { code: 'UNSAFE_PATH' });
  assert.equal(read('src/a.ts'), 'old');
  const next = guard([create]);
  renameSync(root, join(base, 'previous'));
  mkdirSync(root);
  assert.throws(() => next.commit(), { code: 'STALE' });
  assert.deepEqual(readdirSync(root), []);
});

test('a failed dependency check or a late file creation aborts without residue', (t) => {
  const { file, guard, write, read } = fixture(t);
  const tx = guard([replace(), create, remove]);
  assert.throws(
    () =>
      tx.commit(() => {
        throw new Error('cancelled');
      }),
    /cancelled/,
  );
  assert.deepEqual(readdirSync(file('src')).sort(), ['a.ts', 'b.ts']);
  const stale = guard([replace(), remove, create]);
  const original = statSync(file('src/a.ts'));
  assert.throws(() => stale.commit(() => write(create.path, 'written elsewhere')), { code: 'STALE' });
  assert.equal(statSync(file('src/a.ts')).ino, original.ino);
  assert.equal(read('src/a.ts'), 'old');
  assert.equal(read('src/b.ts'), 'previous');
  assert.equal(read(create.path), 'written elsewhere');
});

test('failed staging leaves a concurrent replacement of the staging file untouched', (t) => {
  const { file, guard, read } = fixture(t);
  const tx = guard([replace()]);
  const hook = t.mock.method(fs, 'writeFileSync');
  let replaced;
  hook.mock.mockImplementationOnce(() => {
    replaced = file('src/' + readdirSync(file('src')).find((p) => p.endsWith('.tmp')));
    fs.unlinkSync(replaced);
    writeFileSync(replaced, 'other');
    throw Object.assign(new Error('Disk fault'), { code: 'EIO' });
  });
  try {
    assert.throws(() => tx.commit(), { code: 'EIO' });
  } finally {
    hook.mock.restore();
  }
  assert.equal(read('src/a.ts'), 'old');
  assert.equal(readFileSync(replaced, 'utf8'), 'other');
});

test('a failed temp cleanup after exclusive creation cannot leave a partial edit', (t) => {
  const { file, guard, read } = fixture(t);
  const tx = guard([remove, create]);
  const hook = t.mock.method(fs, 'unlinkSync');
  hook.mock.mockImplementationOnce(() => {
    throw Object.assign(new Error('Disk fault'), { code: 'EIO' });
  }, 1);
  try {
    assert.throws(() => tx.commit(), { code: 'EIO' });
  } finally {
    hook.mock.restore();
  }
  assert.equal(read('src/b.ts'), 'previous');
  assert.deepEqual(readdirSync(file('src')).sort(), ['a.ts', 'b.ts']);
});

test('an earlier target changing during publication aborts the remaining batch without clobbering it', (t) => {
  const { file, guard, read, write } = fixture(t);
  const tx = guard([replace(), { ...remove, after: 'last' }]);
  const hook = t.mock.method(fs, 'renameSync');
  hook.mock.mockImplementationOnce((from, to) => {
    renameSync(from, to);
    write('src/a.ts', 'external edit');
  }, 1);
  try {
    assert.throws(() => tx.commit(), { code: 'ROLLBACK_CONFLICT' });
  } finally {
    hook.mock.restore();
  }
  assert.equal(read('src/a.ts'), 'external edit');
  assert.equal(read('src/b.ts'), 'previous');
  assert.deepEqual(readdirSync(file('src')).sort(), ['a.ts', 'b.ts']);
});

test('a concurrent write to a newly installed inode cannot earn success', (t) => {
  const { guard, write, read } = fixture(t);
  const tx = guard([replace()]);
  const hook = t.mock.method(fs, 'renameSync');
  hook.mock.mockImplementationOnce((from, to) => {
    renameSync(from, to);
    write('src/a.ts', 'concurrent');
  });
  try {
    assert.throws(() => tx.commit(), { code: 'ROLLBACK_CONFLICT' });
  } finally {
    hook.mock.restore();
  }
  assert.equal(read('src/a.ts'), 'concurrent');
});

test('failed publication rolls back only files still owned by this batch', (t) => {
  for (const concurrent of [false, true]) {
    const { guard, write, read, file } = fixture(t);
    const tx = guard([replace(), create, { ...remove, after: 'last' }]);
    const hook = t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === file(remove.path)) {
        if (concurrent) write('src/a.ts', 'external edit');
        throw Object.assign(new Error('Disk fault'), { code: 'EIO' });
      }
      return renameSync(from, to);
    });
    try {
      assert.throws(() => tx.commit(), { code: concurrent ? 'ROLLBACK_CONFLICT' : 'EIO' });
    } finally {
      hook.mock.restore();
    }
    assert.equal(read('src/a.ts'), concurrent ? 'external edit' : 'old');
    assert.equal(read('src/b.ts'), 'previous');
    assert.deepEqual(readdirSync(file('src')).sort(), ['a.ts', 'b.ts']);
  }
});
