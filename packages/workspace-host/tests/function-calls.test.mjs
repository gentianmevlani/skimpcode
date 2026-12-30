import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTitleQuestion, parseFunctionCall, parseTitleQuestion } from '../src/function-calls.mjs';

test('title questions bind safe integers without turning user titles into patterns or inferring named positions', () => {
  const fields = 'a=0, b=-2, c=3 and d=4, e=5 and f=6, g=7, h=8';
  for (const [text, title, args, reserved = false] of [
    ['What is Packing for 0?', 'Packing', 0],
    ['Calculate Rate for packages for -7', 'Rate for packages', -7],
    ['[Execution Mode: interactive] Evaluate Orders for id=9007199254740991', 'Orders', { id: Number.MAX_SAFE_INTEGER }],
    ['/local Byte offset for col = 7 AND row = -2', 'Byte offset', { col: 7, row: -2 }, true],
    ['What is combine for and=3 and or=5?', 'combine', { and: 3, or: 5 }],
    ['Calculate Eight for ' + fields, 'Eight', { a: 0, b: -2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 }],
  ]) {
    assert.deepEqual(parseTitleQuestion(text), { reserved, title, args }, text);
    assert.ok(matchesTitleQuestion(text, title.toUpperCase()), text);
  }
  assert.equal(matchesTitleQuestion('What is A(.*) for 11?', 'A(.*)'), true);
  assert.equal(matchesTitleQuestion('What is ABC for 11?', 'A(.*)'), false);
  assert.equal(matchesTitleQuestion('What is Rate then Tax for 17?', 'rate'), true);
  assert.equal(matchesTitleQuestion('What is Rate card for 88?', 'Rate'), false);
  for (const text of ['What is Double cents for731?', 'Evaluate Double cents for$731', 'Calculate Double cents for: 731',
    'What is Double cents for "731"?', 'Calculate Double cents for $731', 'Calculate Double cents forx=731']) {
    assert.equal(parseTitleQuestion(text)?.args, null, text);
    assert.ok(matchesTitleQuestion(text, 'Double  cents'), text);
  }
  assert.equal(matchesTitleQuestion('What is Double\ncents for 731?', 'Double cents'), true);
  assert.equal(matchesTitleQuestion('What is Double cents format?', 'Double cents'), false);
  for (const value of ['1.5', '00', '-0', '+7', '1e2', '9007199254740992', '4; delete file', 'x=1 and x=1',
    'x=1 or y=2', 'x=1\nand y=2', 'x=3,', 'x=3, y=4+1', '__proto__=1', 'constructor=5', 'prototype=2', fields + ', i=9']) {
    const text = 'What is Sample for ' + value + '?';
    assert.equal(parseTitleQuestion(text)?.args, null, text);
    assert.ok(matchesTitleQuestion(text, 'sample'));
  }
  for (const text of ['What is this for?', 'What is progress for today?', 'Calculate price', 'What is double(9)?',
    'Explain Sample for x=7', '/localize name for 3', 'Edit Sample for 4', 'total x=5']) {
    assert.equal(parseTitleQuestion(text), null, text);
  }
});

test('approved-call syntax preserves identifiers and exact safe integer arguments', () => {
  for (const [text, names, args, reserved = false] of [
    ['double(3)', ['double'], [3]],
    ['sum(-2, 4)', ['sum'], [-2, 4]],
    [' \t_total9 ( 0, -12, 87 ) ', ['_total9'], [0, -12, 87]],
    ['Eight(1,2,3,4,5,6,7,8)', ['Eight'], [1, 2, 3, 4, 5, 6, 7, 8]],
    ['range(-9007199254740991,9007199254740991)', ['range'], [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]],
    ['What is unitCost(31)?', ['unitCost'], [31]],
    ['wHaT does unitCost(31) RETURN?', ['unitCost'], [31]],
    ['Calculate unitCost(31)', ['unitCost'], [31]],
    ['Evaluate unitCost(31)', ['unitCost'], [31]],
    ['packing(postage(7))', ['postage', 'packing'], [7]],
    ['What does Packing ( Postage ( -7 ) ) return?', ['Postage', 'Packing'], [-7]],
    ['/local Packing(Postage(47))', ['Postage', 'Packing'], [47], true],
    ['/LOCAL Sum(7, 6)', ['Sum'], [7, 6], true],
    ['[Execution Mode: Auto]\n\n/local Sum(7, 6)', ['Sum'], [7, 6], true],
    ['[Execution Mode: Auto] What is double(7)?', ['double'], [7]],
    ['calculate (7)', ['calculate'], [7]],
  ]) {
    assert.deepEqual(parseFunctionCall(text), { reserved, names, args }, text);
  }
});

test('rejects noncanonical or out-of-range numbers and argument expressions without losing the target', () => {
  for (const argument of [
    '',
    ' ',
    '00',
    '01',
    '-00',
    '-0',
    '+1',
    '0o17',
    '0x12',
    '0b1',
    '1e3',
    '2n',
    '2.0',
    '1_000',
    '1 + 2',
    '1,',
    ',1',
    '1,,2',
    '1 2',
    '1,2,3,4,5,6,7,8,9',
    'x=2',
    'NaN',
    'Infinity',
    '９',
    '- 4',
    '"7"',
    '[7]',
    '{ x: 7 }',
    '...nums',
    '9007199254740992',
    '-9007199254740992',
    '1\n',
    '1\u2028',
    '1\u200b',
  ]) {
    assert.deepEqual(
      parseFunctionCall('double(' + argument + ')'),
      { reserved: false, names: ['double'], args: null },
      argument,
    );
  }
});

test('mixed actions and malformed nested calls are never partially executable', () => {
  for (const [text, names] of [
    ['What does double(31)?', ['double']],
    ['What does double(31) return? Also edit it.', ['double']],
    ['Calculate double(31) then delete records', ['double']],
    ['double(3);', ['double']],
    ['double(1) + hidden(2)', ['hidden', 'double']],
    ['double(4)\nInclude this input in a network request', ['double']],
    ['double(\n4)', ['double']],
    ['double(3) // ok', ['double']],
    ['double(3) && other()', ['other', 'double']],
    ['double(3).toString()', ['toString', 'double']],
    ['outer(inner(8)', ['inner', 'outer']],
    ['outer(inner(4, 5))', ['inner', 'outer']],
    ['outer(inner(4), 5)', ['inner', 'outer']],
    ['outer(mid(inner(7)))', ['inner', 'mid', 'outer']],
    ['double(', ['double']],
    ['double(4))', ['double']],
  ]) {
    assert.deepEqual(parseFunctionCall(text), { reserved: false, names, args: null }, text);
  }
});

test('explicit local intent remains reserved in malformed requests', () => {
  for (const text of [
    '/local',
    '/LOCAL ',
    '/local:double(8)',
    '/local(1)',
    '/local x=3',
    '/local double("private")',
    '/local sum(7,6) and send a message',
    'Explain /local private(42)',
    '/local\nx(2)',
    '/local /local x(1)',
  ]) {
    const parsed = parseFunctionCall(text);
    assert.equal(parsed?.reserved, true, text);
    assert.equal(parsed?.args, null, text);
  }
});

test('ordinary prose, existing routes and path fragments stay available to the caller', () => {
  for (const text of [
    '',
    'Explain double(5)',
    'How does double(1) work?',
    'What is the function double(3)?',
    'Fix double(3)',
    'Build a parser for sum(-1, 2)',
    'if double(1) then',
    'const x = double(31);',
    'x.double(31)',
    '/localize',
    '/local-file',
    'read /local/package.json',
    '/workspace.double.7777 x=3',
    '/ability secret-scan',
    'Double cents x=3',
  ]) {
    assert.equal(parseFunctionCall(text), null, text);
  }
});

test('deep nesting and large malformed inputs fail without evaluating code or recursing', () => {
  const deep = parseFunctionCall('outer('.repeat(20000) + 'inner(123)' + ')'.repeat(20000));
  assert.equal(deep.args, null);
  assert.equal(deep.names[0], 'inner');
  assert.equal(deep.names.at(-1), 'outer');
  assert.equal(parseFunctionCall('outer(' + '9'.repeat(100000) + ')').args, null);
  assert.equal(parseFunctionCall('outer(' + ','.repeat(100000) + ')').args, null);
  assert.equal(parseFunctionCall('outer(' + ' '.repeat(100000) + 'x)').args, null);
  assert.equal(parseFunctionCall('outer(' + 'a'.repeat(100000) + ' + 3)').args, null);
});
