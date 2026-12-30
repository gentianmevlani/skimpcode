import { sha256Hex as hash } from './internal/crypto-canon.mjs';

// Enumerate words over two event variables, then group by observed final
// state. No equations are supplied. Keep the complete set of candidate
// pairs so a false equality cannot conceal a surviving sub-class.
const words = ['A', 'B'];
for (let i = 0; words[i].length < 3; i++) words.push(words[i] + 'A', words[i] + 'B');

export function observeHistories(id, training, checks, evaluate) {
  const seen = new Set();
  function measure(rows) {
    return rows.map(([initial, a, b]) => {
      const key = JSON.stringify([initial, ...[a,b].sort((x,y) => {
        const left = JSON.stringify(x), right = JSON.stringify(y);
        return left < right ? -1 : left > right ? 1 : 0;
      })]);
      if (seen.has(key)) throw Object.assign(Error('LEAKED_PAIR'), { code: 'LEAKED_PAIR' });
      seen.add(key);
      const states = new Map();
      for (const word of words) {
        const stream = [initial, ...Array.from(word, letter => letter === 'A' ? a : b)];
        states.set(word, JSON.stringify(evaluate(stream).at(-1)));
      }
      return states;
    });
  }
  const fit = measure(training);
  const proposals = [];
  for (const [i, x] of words.entries()) {
    for (const y of words.slice(i + 1)) {
      if (fit.every(row => row.get(x) === row.get(y))) proposals.push([x, y]);
    }
  }
  const test = measure(checks);
  const observed = [], rejected = [];
  for (const [x, y] of proposals) {
    const witness = test.findIndex(row => row.get(x) !== row.get(y));
    if (witness < 0) observed.push([x, y]);
    else rejected.push({ pair: [x, y], witness });
  }

  // Both clients read the same old state. Last writer publishes either A
  // or B alone. A result outside both serial outcomes proves a lost update.
  // A match says nothing about intermediate observations or returned values.
  const races = [];
  for (const [index, row] of test.entries()) {
    const serial = new Set([row.get('AB'), row.get('BA')]);
    const unsafe = ['A','B'].filter(writer => !serial.has(row.get(writer)));
    if (unsafe.length) races.push({ index, unsafe, sameSerialResult: serial.size === 1 });
  }
  return { id, trainingHash: hash(training), checkHash: hash(checks), testedPairs: 91,
    observed, rejected, races };
}

// A ruleset works on positional op tags. The only data comparisons available
// are equality of keys, and a stable ordering for same-tag permutations.
// The stream adapter treats the initial list and each incoming list as
// different event sources. No operation name is interpreted.
const fail = code => { throw Object.assign(Error(code), { code }); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const project = event => event.length === 3 ? [event[1], event[2]] : event[1];
const tick = cost => {
  if (cost.operations >= cost.limit) fail('OPERATION_BUDGET');
  cost.operations++;
};

// Normalize *one* incoming event against an already normalized prefix.
// After a swap, finish the incoming event before reinserting the displaced
// neighbour. Every swap descends a strict rank, every other edit shrinks.
export function step(prefix, event, rules, cost, missing, combine) {
  const todo = [event];
  while (todo.length) {
    tick(cost);
    const b = todo.pop(), a = prefix.at(-1);
    const j = rules.tags.indexOf(b[0]);
    if (j < 0 || rules.arities[j] !== b.length) fail('UNKNOWN_EVENT');
    if (!a) {
      if (rules.roots[j]) prefix.push(b);
      continue;
    }
    const i = rules.tags.indexOf(a[0]);
    const guard = a.length < 2 || b.length < 2 ? 'any' : a[1] === b[1] ? 'eq' : 'ne';
    const key = [i, j, guard].join(':');
    const action = rules.pairs[key] ?? missing(i, j, guard, key);
    if (action === 'keep') prefix.push(b);
    else if (action !== 'left') {
      prefix.pop();
      if (action === 'right') todo.push(b);
      else if (action === 'swap') {
        if (guard !== 'ne') fail('INVALID_SWAP');
        if (i === j && a[1] < b[1]) prefix.push(a, b);
        else todo.push(a, b);
      } else if (action !== 'empty') {
        const n = combine(action, a[2], b[2]);
        if (!Number.isSafeInteger(n)) fail('VALUE_BUDGET');
        todo.push([a[0], a[1], n]);
      }
    }
  }
}

function fold(rules, stream, input, cost, missing, combine, expected) {
  const prefix = [], results = [];
  for (const [n, item] of input.entries()) {
    if (stream) {
      for (const value of item) step(prefix, [n ? '1' : '0', value], rules, cost, missing, combine);
    } else step(prefix, item, rules, cost, missing, combine);
    if (prefix.length > 128) fail('VALUE_BUDGET');
    const row = prefix.map(project);
    if (stream && n === 0) {
      if (!eq(row, item)) fail('INCOMPATIBLE_INITIAL_STATE');
    } else {
      if (expected && !eq(row, expected[results.length])) return false;
      results.push(row);
    }
  }
  return results;
}

export function foldNormalizedHistory(program, input, cost, combine) {
  const rules = program.rules;
  const result = fold(rules, program.input === 'stream', input, cost, (i,j) => {
    // Initial list construction preserves every element by contract.
    // Never infer behavior for unseen event guards from root behavior.
    if (program.input === 'stream' && i === 0 && j === 0) return 'keep';
    fail('UNOBSERVED_TRANSITION');
  }, combine);
  if (JSON.stringify(result).length > 16384) fail('VALUE_BUDGET');
  return result;
}

// Rank constraints are inferred from successful swaps, not op spelling.
// A cycle could make reinsertion loop. Same-tag swaps use key order.
export function acyclic(pairs, count) {
  const edges = Array.from({ length: count }, () => []);
  for (const [key, action] of Object.entries(pairs)) {
    if (action !== 'swap') continue;
    const [i, j] = key.split(':').map(Number);
    if (i !== j) edges[i].push(j);
  }
  const visiting = new Set();
  function visit(i) {
    if (visiting.has(i)) return false;
    visiting.add(i);
    if (!edges[i].every(visit)) return false;
    visiting.delete(i);
    return true;
  }
  return edges.every((_, i) => visit(i));
}

export function compileFold(input, rules) {
  const output = input === 'stream' ? 'history' : 'observations';
  const merge = 'foldNormalizedHistory';
  if (!['stream','events'].includes(input) || !acyclic(rules.pairs, rules.tags.length)) fail('INVALID_FOLD');
  const id = hash({ input, output, merge, rules });
  return { id, input, output, merge, rules, steps: [], size: rules.tags.length + Object.keys(rules.pairs).length, generation: 1 };
}

// Quotient by an inductive invariant, never by action order. Only one
// tag can survive at root or via keep. Its sorted insertion and contracting
// equality guard preserve strict key order. Replaying a non-emitting event
// through the strictly smaller keys below a match cannot change that prefix
// when every unequal interaction swaps. This proof does not apply to bags.
export function simplify(rules) {
  const { roots, pairs, arities } = rules;
  const i = roots.indexOf(true);
  if (i < 0 || roots.lastIndexOf(true) !== i || pairs[i+':'+i+':ne'] !== 'swap') return rules;
  const duplicate = i+':'+i+':eq';
  if (!pairs[duplicate] || pairs[duplicate] === 'keep') return rules;
  if (arities[i] === 2 && pairs[duplicate] === 'right') pairs[duplicate] = 'left';
  for (let j = 0; j < roots.length; j++) {
    const key = i+':'+j;
    if (!roots[j] && pairs[key+':ne'] === 'swap' && pairs[key+':eq'] === 'right') {
      pairs[key+':eq'] = 'empty';
    }
  }
  return rules;
}

export function choices({ roots, arities }, i, j, guard, expressions) {
  const actions = ['left', 'right', 'empty'];
  if (roots[j]) actions.push('keep');
  if (guard === 'ne') actions.push('swap');
  if (guard === 'eq' && i === j && arities[i] === 3) actions.push(...expressions);
  return actions;
}

// Assign actions only at reached adjacencies. A disagreement at any observed
// prefix kills the branch. Candidate and execution budgets are independent.
export function discoverFold(input, training, cost, budget, expressions, combine) {
  const stream = input === 'stream';
  // Pure prefix rewrites cannot manufacture fresh keys. Prune this whole
  // branch before enumerating actions if even one such key is required.
  if (stream) {
    if (cost.attempts >= budget) fail('SEARCH_BUDGET');
    cost.attempts++;
    for (const row of training) {
      const keys = new Set(row.input[0]);
      for (const [i, result] of row.output.entries()) {
        tick(cost);
        for (const key of row.input[i + 1]) keys.add(key);
        if (result.some(key => !keys.has(key))) return;
      }
    }
  }
  const schema = new Map();
  if (stream) {
    schema.set('0', 2);
    schema.set('1', 2);
  } else {
    for (const row of training) for (const event of row.input) {
      if (schema.has(event[0]) && schema.get(event[0]) !== event.length) fail('INCONSISTENT_EVENT');
      schema.set(event[0], event.length);
    }
  }
  const tags = [...schema.keys()], arities = [...schema.values()];
  if (!tags.length || tags.length > 6) fail('EVENT_BUDGET');
  const fits = new Map();
  const pairs = stream ? { '0:0:eq': 'keep', '0:0:ne': 'keep' } : {};
  const roots = [];
  const rules = { tags, arities, roots, pairs };
  function search() {
    if (cost.attempts >= budget) fail('SEARCH_BUDGET');
    cost.attempts++;
    if (!acyclic(pairs, tags.length)) return;
    try {
      for (const row of training) {
        const match = fold(rules, stream, row.input, cost, (i,j,guard,key) => {
          throw { choice: true, i, j, guard, key };
        }, combine, row.output);
        if (!match) return;
      }
      if (fits.size >= 64) fail('HYPOTHESIS_BUDGET');
      const program = compileFold(input, simplify(structuredClone(rules)));
      fits.set(program.id, program);
    } catch (e) {
      if (['VALUE_BUDGET', 'INCOMPATIBLE_INITIAL_STATE'].includes(e.code)) return;
      if (!e.choice) throw e;
      const { i, j, guard, key } = e;
      const actions = choices(rules, i, j, guard, expressions);
      for (const action of actions) {
        pairs[key] = action;
        search();
        delete pairs[key];
      }
    }
  }
  function chooseRoots(i) {
    if (i === tags.length) return search();
    const choices = arities[i] === 1 ? [false] : stream && i === 0 ? [true] : [false, true];
    for (const keep of choices) {
      roots[i] = keep;
      chooseRoots(i + 1);
    }
  }
  chooseRoots(0);
  return [...fits.values()];
}

// Canonical order types cover equality and lexical guards. Payloads form
// a finite probe domain, not a completeness claim over safe integers.
function* witnesses(programs) {
  const stream = programs[0].input === 'stream';
  const schema = new Map();
  for (const { rules } of programs) {
    rules.tags.forEach((tag, i) => schema.set(tag, rules.arities[i]));
  }
  function* words(n, prefix, keys) {
    if (!n) {
      if (stream) {
        const at = prefix.findIndex(e => e[0] === '1');
        if (at >= 0) yield [prefix.slice(0, at).map(e => e[1]), ...prefix.slice(at).map(e => [e[1]])];
      } else yield prefix;
      return;
    }
    for (const [tag, arity] of schema) {
      if (stream && tag === '0' && prefix.at(-1)?.[0] === '1') continue;
      if (arity === 1) yield* words(n - 1, [...prefix, [tag]], keys);
      else for (const key of keys) {
        if (arity === 2) yield* words(n - 1, [...prefix, [tag, key]], keys);
        else for (const value of [2, -3]) yield* words(n - 1, [...prefix, [tag, key, value]], keys);
      }
    }
  }
  for (let length = 2; length <= 4; length++) {
    const keys = Array.from({ length }, (_, i) => 'probe/' + i);
    for (const input of words(length, [], keys)) yield { input, length };
  }
}

export function resolveFolds(programs, cost, combine, query,
  predict = (p, x) => foldNormalizedHistory(p, x, cost, combine)) {
  if (!programs?.length) return;
  if (programs.length === 1) return programs[0];
  for (const { input, length } of witnesses(programs)) {
    const predictions = new Map();
    for (const p of programs) {
      try {
        const out = JSON.stringify(predict(p, input));
        if (!predictions.has(out)) predictions.set(out, []);
        predictions.get(out).push(p);
      } catch (e) {
        // A partial table makes no prediction outside its learned domain.
        if (!['UNKNOWN_EVENT','UNOBSERVED_TRANSITION','VALUE_BUDGET'].includes(e.code)) throw e;
      }
    }
    if (predictions.size < 2) continue;
    const answer = query(input, length, programs.length);
    programs = predictions.get(JSON.stringify(answer));
    if (!programs) fail('ORACLE_MISMATCH');
    if (programs.length === 1) return programs[0];
  }
  fail('UNRESOLVED_REWRITE');
}

// A sparse task may match a lone inherited reducer even when its behavior
// has changed. Challenge *every* matching normalized stream with single
// pair-action edits. Stay within its observed guards and fixed root types.
// Unlike exact replay, this may learn a new table after fresh verification.
export function challengeStreams(priors, training, cost, budget) {
  const seen = new Set(priors.map(p => p.id));
  const fits = priors.slice();
  for (const { rules } of priors) {
    for (const [key, old] of Object.entries(rules.pairs)) {
      const [a,b,guard] = key.split(':');
      if (a === '0' && b === '0') continue;
      for (const action of choices(rules, Number(a), Number(b), guard, [])) {
        if (action === old) continue;
        const trial = structuredClone(rules);
        trial.pairs[key] = action;
        if (!acyclic(trial.pairs, 2)) continue;
        const p = compileFold('stream', trial);
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        if (cost.attempts >= budget) fail('SEARCH_BUDGET');
        cost.attempts++;
        try {
          if (training.every(r => fold(trial, true, r.input, cost, () => fail('UNOBSERVED_TRANSITION'),
            undefined, r.output))) fits.push(p);
        } catch (e) {
          if (!['VALUE_BUDGET','UNOBSERVED_TRANSITION','INCOMPATIBLE_INITIAL_STATE'].includes(e.code)) throw e;
        }
      }
    }
  }
  return fits;
}
