import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { repairChoices } from '../src/repair-library.mjs';
import { lessons } from '../src/repair-lessons.mjs';

// Only trusted, source-controlled examples from this module's sibling package.
// No workspace text, downloaded model responses or user data are executed.
function passes(code, [x, y, expected]) {
  const original = structuredClone(x);
  const body = code.startsWith('const ') ? code : 'return (' + code + ')';
  return (
    isDeepStrictEqual(new Function('x', 'y', '"use strict"; ' + body)(original, y), expected) &&
    isDeepStrictEqual(original, x)
  );
}

test('lesson IDs are unique', () => {
  assert.equal(new Set(lessons.map((r) => r.id)).size, lessons.length);
});
for (const r of lessons)
  test(r.id, () => {
    assert.ok(r.checks.length >= 3);
    assert.ok(
      r.checks.some((v) => !passes(r.before, v)),
      'missing negative witness',
    );
    assert.ok(
      r.checks.every((v) => passes(r.after, v)),
      'teacher failed',
    );
    if (r.from) {
      assert.equal(r.before.replace(r.from, r.to), r.after);
      const rename = (s) => s.replace(/\bx\b/g, 'quantity').replace(/\by\b/g, 'basis');
      const options = repairChoices('example.ts', rename(r.before), r.terms);
      assert.ok(
        options.some((p) => p.lesson === r.id && p.replacement === rename(r.after)),
        'failed to bind new names',
      );
    }
  });

test('bind a different identifier and constant, leave comments and strings out', () => {
  const s = '// count > 7\nconst msg = "size > 7";\nfunction ready(n: number) { return n > 7; }';
  const list = repairChoices('limit.ts', s, 'Fix ready to return true at the inclusive minimum.');
  assert.ok(list.some((r) => r.target === 'n > 7' && r.replacement === 'n >= 7'));
  assert.ok(list.every((r) => r.target === 'n > 7'));
});
test('ambiguous targets and malformed sources do not produce proposals', () => {
  for (const text of [
    'x > y; x > y;',
    'return x > ;',
    'const s = "x > y";',
    '// x > y',
    'x > y;' + ' '.repeat(65000),
  ])
    assert.deepEqual(repairChoices('lib.js', text, 'inclusive minimum'), []);
  assert.deepEqual(repairChoices('data.csv', 'a > b', 'inclusive minimum'), []);
});
test('explicit imported helpers only and literal regex branches only', () => {
  const code = 'import { roundCost } from "./cost"; const v = p === null ? null : p;';
  assert.ok(
    repairChoices('index.ts', code, 'Convert via roundCost helper').some((p) =>
      p.replacement.endsWith('roundCost(p)'),
    ),
  );
  assert.ok(
    !repairChoices('index.ts', code, 'Convert via other helper').some((p) => p.lesson === 'nullable-map'),
  );
  assert.deepEqual(repairChoices('index.ts', 'const ok = /^(yes|true)$/;', 'Extend regex with ".*"'), []);
});
test('type-only imports cannot be used as converters', () => {
  const source = 'import type { Foo } from "./a"; const b = v === null ? null : v;';
  assert.ok(
    !repairChoices('x.ts', source, 'convert via Foo helper').some((r) => r.lesson === 'nullable-map'),
  );
});
test('match rounding direction and do not force a solution across conflicting instructions', () => {
  const list = (prompt) => repairChoices('amount.ts', 'const result = Math.floor(cost);', prompt);
  assert.equal(list('For nearest pricing tiers, round the amount up.')[0].replacement, 'Math.ceil(cost)');
  assert.deepEqual(list('Round down here but round up there.'), []);
});
test('preserve the direction of a guarded branch', () => {
  const code =
    "if (side.includes('w')) width = Math.min(w, 8);\nif (side.includes('e')) width = Math.min(w, 9);";
  assert.equal(repairChoices('box.ts', code, 'Clamp the east boundary to a minimum')[0].line, 2);
});
test('file names alone neither select methods nor authorize replacements', () => {
  assert.deepEqual(
    repairChoices(
      'data-filter.ts',
      'items.map(item => item.title)',
      'Read data-filter.ts and update the label.',
    ),
    [],
  );
});
test('bind typed payloads from the request, without source example constants', () => {
  assert.ok(
    repairChoices('lib.ts', 'const DEPTH = 2;', 'Set maximum depth to 37').some(
      (x) => x.replacement === 'DEPTH = 37',
    ),
  );
  assert.ok(
    repairChoices('lib.ts', 'if (items.length < 6) return;', 'Lower the threshold to five').some(
      (x) => x.replacement === 'items.length < 5',
    ),
  );
  assert.ok(
    repairChoices('lib.ts', 'const ok = /^(?:red|blue)$/;', 'Extend the regex to accept "jade"').some((x) =>
      x.replacement.includes('|jade'),
    ),
  );
});
