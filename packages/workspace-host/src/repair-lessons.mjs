// Frontier-authored solutions. Each example has a negative witness (broken code
// fails at least one check) and independent positive and boundary expectations.
// Nothing here is executed in a workspace. Only the offline verifier runs examples.
export const teacher = { author: 'OpenAI Codex', version: 1, authoringTokens: null };
export const lessons = [];
function lesson(kind, id, terms, from, to, before, after, checks) {
  lessons.push({ kind, id, terms, from, to, before, after, checks });
}
function binary(id, terms, from, to, checks) {
  const expr = (op) => 'x ' + op + ' y';
  lesson('binary', id, terms, from, to, expr(from), expr(to), checks);
}
const compare = [
  [2, 3],
  [3, 3],
  [4, 3],
];
for (const [id, terms, from, to, out] of [
  [
    'inclusive-floor',
    'minimum at least include inclusive already reaches full capacity cap refuse refused',
    '>',
    '>=',
    [false, true, true],
  ],
  ['strict-floor', 'strict higher above more than exceeds exclude equal', '>=', '>', [false, false, true]],
  [
    'inclusive-ceiling',
    'maximum at most through up to inclusive include equal',
    '<',
    '<=',
    [true, true, false],
  ],
  ['strict-ceiling', 'strict less below under exclude equal', '<=', '<', [true, false, false]],
  ['greater', 'reverse larger greater descending', '<', '>', [false, false, true]],
  ['less', 'reverse smaller less ascending', '>', '<', [true, false, false]],
  ['lower-bound', 'reverse minimum at least', '<=', '>=', [false, true, true]],
  ['upper-bound', 'reverse maximum at most', '>=', '<=', [true, true, false]],
  ['equal', 'match equal same identity', '!==', '===', [false, true, false]],
  ['different', 'skip matching unequal different exclude', '===', '!==', [true, false, true]],
])
  binary(
    id,
    terms,
    from,
    to,
    compare.map((pair, i) => [...pair, out[i]]),
  );
binary('strict-equality', 'strict equality avoid coercion', '==', '===', [
  [0, false, false],
  [1, 1, true],
  [0, '0', false],
]);
binary('strict-inequality', 'strict inequality avoid coercion', '!=', '!==', [
  [0, false, true],
  [1, 1, false],
  [0, '0', true],
]);
binary('every-condition', 'require both all conjunction', '||', '&&', [
  [true, false, false],
  [true, true, true],
  [false, true, false],
]);
binary('either-condition', 'allow either any alternative', '&&', '||', [
  [true, false, true],
  [false, false, false],
  [false, true, true],
]);
binary('nullish', 'preserve zero false empty default missing', '||', '??', [
  [0, 7, 0],
  [false, true, false],
  [null, 8, 8],
  ['', 'n', ''],
]);
binary('blank-default', 'empty blank fallback falsey', '??', '||', [
  ['', 'a', 'a'],
  [0, 5, 5],
  ['b', 'a', 'b'],
]);
binary('ratio', 'fraction ratio percent per divide average quotient', '*', '/', [
  [9, 4, 2.25],
  [0, 10, 0],
  [-6, 3, -2],
]);
binary('scale', 'multiply scale total product times', '/', '*', [
  [9, 4, 36],
  [0, 10, 0],
  [-6, 3, -18],
]);
binary('difference', 'subtract elapsed remaining difference discount', '+', '-', [
  [9, 4, 5],
  [0, 10, -10],
  [-6, 3, -9],
]);
binary('sum', 'add total combine sum', '-', '+', [
  [9, 4, 13],
  [0, 10, 10],
  [-6, 3, -3],
]);
binary('remainder', 'modulo wrap cycle remainder', '/', '%', [
  [9, 4, 1],
  [10, 5, 0],
  [3, 9, 3],
]);
binary('power', 'power exponent exponential', '^', '**', [
  [3, 4, 81],
  [5, 0, 1],
  [2, 3, 8],
]);
binary('mask', 'mask flags intersection bits', '|', '&', [
  [7, 3, 3],
  [8, 2, 0],
  [0, 0, 0],
]);
binary('union', 'combine flags union bits', '&', '|', [
  [7, 3, 7],
  [8, 2, 10],
  [0, 0, 0],
]);
binary('toggle', 'toggle flags xor', '|', '^', [
  [7, 3, 4],
  [8, 2, 10],
  [0, 0, 0],
]);
binary('unsigned', 'unsigned shift sign', '>>', '>>>', [
  [-1, 1, 2147483647],
  [8, 2, 2],
  [0, 1, 0],
]);

function call(id, terms, from, to, args, checks) {
  const expr = (name) => name + '(' + args + ')';
  lesson('call', id, terms, from, to, expr(from), expr(to), checks);
}
for (const [from, to, terms, out] of [
  ['floor', 'ceil', 'round up ceiling pages', [2, -1, 2]],
  ['ceil', 'floor', 'round down floor buckets', [1, -2, 2]],
  ['round', 'trunc', 'truncate integral toward zero', [1, -1, 2]],
  ['trunc', 'round', 'nearest integer round', [2, -2, 2]],
  ['floor', 'round', 'nearest integer round', [2, -2, 2]],
  ['ceil', 'round', 'nearest integer round', [2, -2, 2]],
])
  call(from + '-' + to, terms, 'Math.' + from, 'Math.' + to, 'x', [
    [1.7, null, out[0]],
    [-1.7, null, out[1]],
    [2, null, out[2]],
  ]);
call('clamp-low', 'minimum lower clamp prevent negative', 'Math.min', 'Math.max', 'x, y', [
  [1, 5, 5],
  [8, 5, 8],
  [0, 0, 0],
]);
call('clamp-high', 'maximum upper clamp cap', 'Math.max', 'Math.min', 'x, y', [
  [1, 5, 1],
  [8, 5, 5],
  [0, 0, 0],
]);
call('decimal', 'parse fraction decimal float', 'parseInt', 'parseFloat', 'x', [
  ['1.5', null, 1.5],
  ['-3.4', null, -3.4],
  ['0', null, 0],
]);
call('integer', 'parse integer whole discard decimals', 'parseFloat', 'parseInt', 'x', [
  ['1.5', null, 1],
  ['-3.4', null, -3],
  ['0', null, 0],
]);
call('finite', 'finite reject coercion strings', 'isFinite', 'Number.isFinite', 'x', [
  ['2', null, false],
  [null, null, false],
  [2, null, true],
]);
call('nan', 'nan strict reject coercion', 'isNaN', 'Number.isNaN', 'x', [
  ['nan', null, false],
  ['3', null, false],
  [2, null, false],
]);
call('safe-integer', 'safe integer precision overflow', 'Number.isInteger', 'Number.isSafeInteger', 'x', [
  [2 ** 54, null, false],
  [3, null, true],
  [1.2, null, false],
]);
call('url-part', 'escape query parameter component slash', 'encodeURI', 'encodeURIComponent', 'x', [
  ['a/b', null, 'a%2Fb'],
  ['x?y', null, 'x%3Fy'],
  ['a', null, 'a'],
]);
call('url-full', 'preserve separators url path', 'encodeURIComponent', 'encodeURI', 'x', [
  ['a/b', null, 'a/b'],
  ['x?y', null, 'x?y'],
  ['a', null, 'a'],
]);
call('decode-part', 'decode query parameter component slash', 'decodeURI', 'decodeURIComponent', 'x', [
  ['a%2Fb', null, 'a/b'],
  ['x%3Fy', null, 'x?y'],
  ['a', null, 'a'],
]);
call('values', 'values instead keys', 'Object.keys', 'Object.values', 'x', [
  [{ q: 1 }, null, [1]],
  [{}, null, []],
  [{ v: false }, null, [false]],
]);
call('keys', 'keys instead values', 'Object.values', 'Object.keys', 'x', [
  [{ q: 1 }, null, ['q']],
  [{}, null, []],
  [{ v: false }, null, ['v']],
]);
call('entries', 'pairs entries keys values', 'Object.keys', 'Object.entries', 'x', [
  [{ q: 1 }, null, [['q', 1]]],
  [{}, null, []],
  [{ v: false }, null, [['v', false]]],
]);

function method(id, terms, from, to, args, checks) {
  const expr = (name) => 'x.' + name + '(' + args + ')';
  lesson('method', id, terms, from, to, expr(from), expr(to), checks);
}
method('lowercase', 'lowercase normalize lower', 'toUpperCase', 'toLowerCase', '', [
  ['Red', null, 'red'],
  ['', null, ''],
  ['123', null, '123'],
]);
method('uppercase', 'uppercase capitalize upper', 'toLowerCase', 'toUpperCase', '', [
  ['Red', null, 'RED'],
  ['', null, ''],
  ['123', null, '123'],
]);
for (const [from, to, terms, result] of [
  ['trimStart', 'trim', 'trim both whitespace', 'go'],
  ['trimEnd', 'trim', 'trim both whitespace', 'go'],
  ['trim', 'trimStart', 'trim leading preserve trailing', 'go '],
  ['trim', 'trimEnd', 'trim trailing preserve leading', ' go'],
])
  method(from + '-' + to, terms, from, to, '', [
    [' go ', null, result],
    ['go', null, 'go'],
    ['', null, ''],
  ]);
for (const [from, to, terms, result] of [
  ['includes', 'startsWith', 'prefix starts beginning', [true, false, false]],
  ['includes', 'endsWith', 'suffix ends extension', [false, true, false]],
  ['startsWith', 'includes', 'substring anywhere contains', [true, true, true]],
  ['endsWith', 'includes', 'substring anywhere contains', [true, true, true]],
  ['startsWith', 'endsWith', 'suffix ends extension', [false, true, false]],
  ['endsWith', 'startsWith', 'prefix starts beginning', [true, false, false]],
])
  method(
    from + '-' + to,
    terms,
    from,
    to,
    'y',
    ['ab', 'ba', 'bab'].map((s, i) => [s, 'a', result[i]]),
  );
method('last-match', 'last occurrence index', 'indexOf', 'lastIndexOf', 'y', [
  ['aba', 'a', 2],
  ['abc', 'd', -1],
  ['abc', 'b', 1],
]);
method('first-match', 'first occurrence index', 'lastIndexOf', 'indexOf', 'y', [
  ['aba', 'a', 0],
  ['abc', 'd', -1],
  ['abc', 'b', 1],
]);
method('all-matches', 'replace every occurrence global', 'replace', 'replaceAll', 'y, "_"', [
  ['aba', 'a', '_b_'],
  ['ac', 'z', 'ac'],
  ['a', 'a', '_'],
]);
method('negative-start', 'negative offsets end slice', 'substring', 'slice', 'y', [
  ['road', -2, 'ad'],
  ['abc', 0, 'abc'],
  ['abc', 2, 'c'],
]);
method('copy', 'immutable copy avoid mutation', 'splice', 'slice', 'y', [
  [[1, 2, 3], 1, [2, 3]],
  [[1], 0, [1]],
  [[], 0, []],
]);
method('array-any', 'any exists some', 'every', 'some', 'n => n > 0', [
  [[1, -1], null, true],
  [[], null, false],
  [[-1], null, false],
]);
method('array-all', 'all every must', 'some', 'every', 'n => n > 0', [
  [[1, -1], null, false],
  [[], null, true],
  [[1], null, true],
]);
method('array-filter', 'keep matching filter', 'map', 'filter', 'n => n > 0', [
  [[1, -1], null, [1]],
  [[], null, []],
  [[-1], null, []],
]);
method('array-flat', 'flatten nested flat', 'map', 'flatMap', 'n => [n]', [
  [[1, 2], null, [1, 2]],
  [[], null, []],
  [[4], null, [4]],
]);
method('array-find', 'first matching item', 'filter', 'find', 'n => n > 0', [
  [[1, 2], null, 1],
  [[0, 2], null, 2],
  [[-1, 4], null, 4],
]);
method('array-index', 'matching position index', 'find', 'findIndex', 'n => n > 0', [
  [[0, 2], null, 1],
  [[], null, -1],
  [[3], null, 0],
]);
method('immutable-sort', 'avoid mutation immutable sorted', 'sort', 'toSorted', '', [
  [[3, 1], null, [1, 3]],
  [[], null, []],
  [[1], null, [1]],
]);
method('immutable-reverse', 'avoid mutation immutable reverse', 'reverse', 'toReversed', '', [
  [[3, 1], null, [1, 3]],
  [[], null, []],
  [[1], null, [1]],
]);
method('padding-left', 'leading left pad', 'padEnd', 'padStart', 'y, "0"', [
  ['7', 2, '07'],
  ['ab', 2, 'ab'],
  ['', 2, '00'],
]);
method('padding-right', 'trailing right pad', 'padStart', 'padEnd', 'y, "0"', [
  ['7', 2, '70'],
  ['ab', 2, 'ab'],
  ['', 2, '00'],
]);

// Typed bindings. The target supplies identifiers, the request supplies new values.
lesson(
  'constant',
  'capacity',
  'maximum capacity limit size newest input cap allow increase change keep',
  null,
  null,
  'const QUOTA = 8; return x.slice(-QUOTA)',
  'const QUOTA = 6; return x.slice(-QUOTA)',
  [
    ['abcdefg', null, 'bcdefg'],
    ['abc', null, 'abc'],
    ['', null, ''],
  ],
);
lesson(
  'threshold',
  'boundary',
  'exactly minimum threshold limit fewer less more above below',
  null,
  null,
  'x.length < 9',
  'x.length < 7',
  [
    [[1], null, true],
    ['abcdefg', null, false],
    ['abcdefghij', null, false],
  ],
);
lesson(
  'wrap',
  'nullable-map',
  'helper convert preserve null missing transform',
  null,
  null,
  'x === null ? null : x',
  'x === null ? null : Math.abs(x)',
  [
    [-7, null, 7],
    [null, null, null],
    [0, null, 0],
  ],
);
lesson(
  'regex',
  'alternation',
  'recognize extend regex alongside alternatives support match accept',
  null,
  null,
  '/^(?:ok|good)$/i.test(x)',
  '/^(?:ok|good|fine)$/i.test(x)',
  [
    ['Fine', null, true],
    ['ok', null, true],
    ['bad', null, false],
  ],
);
