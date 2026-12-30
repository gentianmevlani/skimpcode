import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeStructuredFileDiff as diff } from '../src/transactional-recovery.mjs';

const L = (n) => Array.from({ length: n }, (_, i) => `line${i}`).join('\n');

/** Applies the generated patch with git to a file holding `before`; returns what the file holds afterwards (null if deleted). */
function gitApply(before, after) {
  const dir = mkdtempSync(join(tmpdir(), 'file-diff-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (before !== null) writeFileSync(join(dir, 'f.txt'), before);
  writeFileSync(join(dir, 'p.patch'), `${diff(before, after, 'f.txt').unifiedDiff}\n`);
  execFileSync('git', ['apply', 'p.patch'], { cwd: dir, stdio: 'pipe' });
  return existsSync(join(dir, 'f.txt')) ? readFileSync(join(dir, 'f.txt'), 'utf8') : null;
}

test('generated diffs apply with git apply', () => {
  const nl = `${L(30)}\n`;
  const cases = [
    [nl, nl.replace('line5\n', 'LINE5\n')],
    [nl, nl.replace('line2\n', 'X\n').replace('line25\n', 'Y\n')],
    [nl, `${L(28)}\n`],
    [nl, `${nl}more\n`],
    [nl, nl.replace('line29\n', 'last\n')],
    [nl, L(30)],
    [L(30), nl],
    [L(30), L(30).replace('line29', 'end')],
    [null, 'one\ntwo\n'],
    ['x\ny\n', null],
  ];
  for (const [before, after] of cases) assert.equal(gitApply(before, after), after, JSON.stringify(after?.slice(-20)));
});

test('line text and counts are unchanged by line endings', () => {
  const d = diff('a\nb\n', 'a\nc\n', 'f.txt');
  assert.equal(d.additions, 1);
  assert.equal(d.deletions, 1);
  assert.deepEqual(d.hunks[0].lines.map((l) => l.text), ['a', 'b', 'c']);
  assert.equal(diff('a\n', 'a\n', 'f.txt').unifiedDiff, '');
});
