// A bounded two-register grammar. One rewrite table handles keyed data.
// The second rewrites references to immutable prefixes of the first.
// Search infers which nullary tags capture, restore and discard. No tag
// spelling, routing table or component examples come from the caller.
import { acyclic, choices, compileFold, simplify, step } from './history-laws.mjs';
import { sha256Hex as hash } from './internal/crypto-canon.mjs';

const fail = code => { throw Object.assign(Error(code), { code }); };
const shapes = [[3, 2], [2, 1]];
const compatible = (rules, k) => rules?.tags.length === 2 &&
  shapes[k].every(n => rules.arities.includes(n));

function component(part, k, library) {
  if (typeof part !== 'string') {
    if (!compatible(part, k)) fail('INVALID_COMPONENT');
    return compileFold('events', part);
  }
  const op = library.get(part);
  if (op?.input !== 'events' || op.merge !== 'foldNormalizedHistory' ||
      !compatible(op.rules, k)) fail('INVALID_DEPENDENCY');
  return op;
}

export function compileSnapshots(rules, library) {
  const { tags, parts, arities } = rules;
  if (tags.length !== 5 || new Set(tags).size !== 5 || parts.length !== 2 ||
      JSON.stringify(arities) !== '[3,2,1,1,1]') fail('INVALID_COMPONENT');
  const input = 'transactions', output = 'observations', merge = 'foldSnapshots';
  const steps = [];
  let size = 3, generation = 1;
  for (const [k, part] of parts.entries()) {
    const op = component(part, k, library);
    size += op.size;
    if (typeof part === 'string') {
      steps.push({ id: part, map: false, input: op.input, output: op.output });
      generation = Math.max(generation, op.generation + 1);
    }
  }
  if (size > 32 || generation > 8) fail('PROGRAM_BUDGET');
  return { input, output, merge, rules, steps, size, generation, id: hash({ input, output, merge, rules }) };
}

function run({ tags, arities }, tables, input, cost, combine, missing, expected) {
  const history = [], frames = [], saved = new Map();
  let data = [];
  function feed(k, prefix, arity, args) {
    const rules = tables[k];
    const tag = rules.tags[rules.arities.indexOf(arity)];
    step(prefix, [tag, ...args], rules, cost, (...args) => missing(k, ...args), combine);
  }
  for (const [index, event] of input.entries()) {
    const slot = tags.indexOf(event[0]);
    if (tags.length === 2 && event.length === 1) throw { route: true };
    if (slot < 0 || arities[slot] !== event.length) fail('UNKNOWN_EVENT');
    if (slot < 2) feed(0, data, event.length, event.slice(1));
    else if (slot === 2) {
      const ref = hash(['snapshot', index]);
      saved.set(ref, data.slice());
      feed(1, frames, 2, [ref]);
    } else {
      const ref = frames.at(-1)?.[1];
      feed(1, frames, 1, []);
      if (slot === 3 && ref !== undefined) data = saved.get(ref).slice();
    }
    const row = data.map(e => e.length === 3 ? [e[1], e[2]] : e[1]);
    if (expected && JSON.stringify(row) !== JSON.stringify(expected[index])) return false;
    history.push(row);
  }
  if (JSON.stringify(history).length > 16384) fail('VALUE_BUDGET');
  return history;
}

export function runSnapshots(program, input, library, cost, combine) {
  const tables = program.rules.parts.map((part, k) => {
    const op = component(part, k, library);
    if (op.revoked) fail('REVOKED_DEPENDENCY');
    return op.rules;
  });
  return run(program.rules, tables, input, cost, combine, () => fail('UNOBSERVED_TRANSITION'));
}

function* tables(parent, k) {
  if (parent) return yield parent.rules;
  const arities = shapes[k], tags = ['0','1'];
  for (const a of [false,true]) for (const b of k ? [false] : [false,true]) {
    yield { tags, arities, roots: [a,b], pairs: {} };
  }
}

// Try the most inherited tier first. A static arm gets the identical
// combinator and infers both tables in situ. Every missing adjacency
// branches only when reached, under the same attempt and operation meters.
export function discoverSnapshots(training, pool, library, cost, budget, expressions, combine, expose) {
  const schema = new Map();
  for (const row of training) for (const e of row.input) {
    if (schema.has(e[0]) && schema.get(e[0]) !== e.length) fail('INCONSISTENT_EVENT');
    schema.set(e[0], e.length);
  }
  const ofSize = n => [...schema.keys()].filter(tag => schema.get(tag) === n);
  const controls = ofSize(1);
  if (controls.length !== 3 || ofSize(3).length !== 1 || ofSize(2).length !== 1) fail('BAD_TRANSACTION_SCHEMA');
  const fits = new Map();
  const candidates = shapes.map((_, k) => [
    ...pool.filter(p => p.input === 'events' && p.generation < 8 && compatible(p.rules, k)), null,
  ]);
  function tryPair(parents, parts) {
    function search(tags) {
      const rules = { tags, arities: [3,2,1,1,1] };
      if (cost.attempts >= budget) fail('SEARCH_BUDGET');
      cost.attempts++;
      if (parts.some(p => !acyclic(p.pairs, 2))) return;
      try {
        for (const row of training) {
          if (!run(rules, parts, row.input, cost, combine, (k,i,j,guard,key) => {
            if (parents[k]) fail('UNOBSERVED_TRANSITION');
            throw { choice: true, k, i, j, guard, key };
          }, row.output)) return;
        }
        const program = compileSnapshots({ ...rules,
          parts: parts.map((p,k) => parents[k]?.id ?? simplify(structuredClone(p))) }, library);
        fits.set(program.id, program);
        if (fits.size > 64) fail('HYPOTHESIS_BUDGET');
      } catch (e) {
        if (['VALUE_BUDGET','UNOBSERVED_TRANSITION'].includes(e.code)) return;
        // Share the control-free prefix across the six possible routings.
        if (e.route) {
          for (const first of controls) for (const second of controls) if (first !== second) {
            const last = controls.find(x => x !== first && x !== second);
            search([...tags, first, second, last]);
          }
          return;
        }
        if (!e.choice) throw e;
        const { k, i, j, guard, key } = e;
        for (const action of choices(parts[k], i, j, guard, expressions)) {
          parts[k].pairs[key] = action;
          search(tags);
          delete parts[k].pairs[key];
        }
      }
    }
    search([...ofSize(3), ...ofSize(2)]);
  }
  for (const count of [2,1,0]) {
    for (const a of candidates[0]) for (const b of candidates[1]) {
      if (Number(!!a) + Number(!!b) !== count) continue;
      const before = { ...cost };
      for (const data of tables(a, 0)) for (const frames of tables(b, 1)) {
        tryPair([a,b], [data,frames]);
      }
      for (const parent of [a,b]) if (parent) expose(parent.id, before);
    }
    if (fits.size) return [...fits.values()];
  }
  return [];
}
