import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorkspacePatch } from '../src/edit-patch.mjs';

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n');

test('apply_patch builds one multi-file proposal, including a move and two ordered hunks', () => {
  const source = 'const a = 1;\n\nconst b = 2;\n// tail\n';
  const files = new Map([
    ['src/old name.ts', source],
    ['obsolete', 'old'],
  ]);
  const edits = parseWorkspacePatch(
    patch(
      '*** Add File: src/new.ts',
      '+// header',
      '+',
      '+export {};',
      '*** Delete File: obsolete',
      '*** Update File: src/old name.ts',
      '*** Move to: src/next.ts',
      '@@',
      '-const a = 1;',
      '+const a = 3;',
      ' ',
      '@@',
      '-const b = 2;',
      '+const b = 4;',
      ' // tail',
      '*** End of File',
    ),
    (path) => files.get(path) ?? null,
  );
  assert.deepEqual(edits, [
    { path: 'src/new.ts', before: null, after: '// header\n\nexport {};\n' },
    { path: 'obsolete', before: 'old', after: null },
    { path: 'src/next.ts', before: null, after: 'const a = 3;\n\nconst b = 4;\n// tail\n' },
    { path: 'src/old name.ts', before: source, after: null },
  ]);
  assert.equal(files.get('src/old name.ts'), source);
  assert.equal(files.size, 2);
});

test('exact context, named sections and EOF disambiguate repeated lines', () => {
  const read = () => 'a\nrepeat\nb\nrepeat\n';
  for (const hunk of [
    ['@@ b', '-repeat', '+changed'],
    ['@@', '-repeat', '+changed', '*** End of File'],
    [' b', '-repeat', '+changed'],
  ]) {
    const [edit] = parseWorkspacePatch(patch('*** Update File: foo', ...hunk), read);
    assert.equal(edit.after, 'a\nrepeat\nb\nchanged\n');
  }
});

test('preserve BOM, line endings, whitespace and final newline policy', () => {
  for (const [before, after] of [
    ['\uFEFFone\r\n two  \r\nthree', '\uFEFFone\r\ninsert\r\ninsert2\r\nthree'],
    ['one\n two  \nthree\n', 'one\ninsert\ninsert2\nthree\n'],
    ['one\r\n two  \r\nthree\r\n', 'one\r\ninsert\r\ninsert2\r\nthree\r\n'],
  ]) {
    const [edit] = parseWorkspacePatch(
      patch('*** Update File: foo', '@@', '- two  ', '+insert', '+insert2'),
      () => before,
    );
    assert.equal(edit.after, after);
  }
  const [append] = parseWorkspacePatch(patch('*** Update File: foo', ' three', '+four'), () => 'one\nthree');
  assert.equal(append.after, 'one\nthree\nfour');
  const [create] = parseWorkspacePatch(patch('*** Add File: hello', '+a', '+b').replaceAll('\n', '\r\n'), () => null);
  assert.equal(create.after, 'a\r\nb\r\n');
});

test('reject ambiguous, missing, overlapping, empty and malformed hunks', () => {
  const read = () => 'head\nsame\nsame\nend\n';
  for (const hunk of [
    [],
    ['@@'],
    ['@@', ' same'],
    ['@@', '+insert'],
    ['@@', '-same', '+new'],
    ['@@ missing', '-end', '+new'],
    ['@@', '-missing', '+new'],
    ['@@', '-head', '+head'],
    ['@@', '-head', '*** End of File'],
    ['@@', '-end', '@@', '-head'],
    ['@@', '@@', '-head'],
    ['@@', '-end', '*** End of File', '+again'],
    ['@@', 'bad prefix'],
    ['*** Delete all files'],
  ]) {
    assert.throws(
      () => parseWorkspacePatch(patch('*** Update File: foo', ...hunk), read),
      { code: 'INVALID_PATCH' },
      JSON.stringify(hunk),
    );
  }
});

test('reject malformed envelopes and unsafe or duplicate paths before reading them', () => {
  const unexpected = () => assert.fail('invalid path reached read callback');
  for (const body of [
    '',
    patch(),
    '*** Begin Patch\n*** Delete File: f',
    '*** End Patch',
    patch('*** Add File: x', '+ok') + 'unexpected',
    ...['../f', 'a/../b', '/root', 'a//b', 'C:\\a', 'foo\0bar'].map((path) => patch('*** Delete File: ' + path)),
  ]) {
    assert.throws(() => parseWorkspacePatch(body, unexpected), { code: 'INVALID_PATCH' });
  }
  let reads = 0;
  assert.throws(
    () =>
      parseWorkspacePatch(patch('*** Delete File: a', '*** Add File: a', '+a'), () => {
        reads++;
        return 'original';
      }),
    { code: 'INVALID_PATCH' },
  );
  assert.ok(reads <= 1);
});

test('file existence conflicts and authorization failures never produce partial proposals', () => {
  for (const [lines, read] of [
    [['*** Update File: x', '-old', '+new'], () => null],
    [['*** Delete File: x'], () => null],
    [['*** Add File: x', '+new'], () => 'old'],
    [['*** Update File: x', '*** Move to: occupied', '-old', '+new'], () => 'old'],
  ]) {
    assert.throws(() => parseWorkspacePatch(patch(...lines), read), { code: 'STALE' });
  }
  const denied = Object.assign(new Error('No permission'), { code: 'DENIED' });
  assert.throws(
    () =>
      parseWorkspacePatch(patch('*** Add File: new', '+ok', '*** Delete File: x'), (path) => {
        if (path === 'x') throw denied;
        return null;
      }),
    (error) => error === denied,
  );
});
