import { compileSnapshots, discoverSnapshots, runSnapshots } from './snapshots.mjs';
import { emitHistoryTransform } from './history-transform.mjs';
import { programMass, weightedSteps } from './levin.mjs';
import { observeHistories, compileFold, discoverFold, foldNormalizedHistory, resolveFolds, challengeStreams } from './history-laws.mjs';
import { sha256Hex as hash, signDomainDigest, verifyDomainDigest } from './internal/crypto-canon.mjs';

// Pure, closed instruction set. Neither tasks nor snapshots supply code.
const domain = 'islx.knowledge.v1\0';
const primitive = [
  ['trim', 'text', 'text', s => s.trim()],
  ['lower', 'text', 'text', s => s.toLowerCase()],
  ['upper', 'text', 'text', s => s.toUpperCase()],
  ['lines', 'text', 'list', s => s.split(/\r?\n/)],
  ['commas', 'text', 'list', s => s.split(',')],
  ['segments', 'text', 'list', s => s.split('/')],
  ['words', 'text', 'list', s => s.split(/\s+/)],
  ['compact', 'list', 'list', a => a.filter(Boolean)],
  ['unique', 'list', 'list', a => [...new Set(a)]],
  ['sort', 'list', 'list', a => [...a].sort()],
  ['reverse', 'list', 'list', a => [...a].reverse()],
  ['first', 'list', 'text', a => a[0] ?? ''],
  ['last', 'list', 'text', a => a.at(-1) ?? ''],
  ['join', 'list', 'text', a => a.join(',')],
  ['count', 'list', 'count', a => a.length],
  ['flatten', 'table', 'list', a => a.flat()],
].map(([id, input, output, run]) => ({ id, input, output, run, size: 1, generation: 0 }));
const base = new Map(primitive.map(p => [p.id, p]));
const lift = new Map([['text','list'], ['list','table'], ['count','counts']]);
// Two-input pure expression grammar shared by same-key value reductions.
// Selection is by agreement with observations, never by event label.
const binary = new Map([
  ['x+y', (x,y) => x+y], ['x-y', (x,y) => x-y], ['x*y', (x,y) => x*y],
  ['min', Math.min], ['max', Math.max],
]);
const scalar = [...binary].map(([id,fn]) => ({
  id, input: 'pair', output: 'integer', run: ([x,y]) => fn(x,y), size: 1, generation: 0,
}));
scalar.push({ id: 'negate', input: 'integer', output: 'integer', run: x => -x, size: 1, generation: 0 });
for (const op of scalar) base.set(op.id, op);

function valueEvaluator(library, cost) {
  return (id, x, y) => apply({ id, map: false, output: 'integer' }, [x, y], library, cost);
}

// Bind the exact signed numeric parents into the fold's revocation graph.
function linkFold(fold, library) {
  const parents = [...new Set(Object.values(fold.rules.pairs))].filter(id => /^[a-f0-9]{64}$/.test(id));
  const steps = parents.map(id => {
    const parent = library.get(id);
    requireThat(parent?.input === 'pair' && parent.output === 'integer', 'INVALID_DEPENDENCY');
    return variants(parent)[0];
  });
  const generation = 1 + Math.max(0, ...parents.map(id => library.get(id).generation));
  requireThat(generation <= 8, 'PROGRAM_BUDGET');
  return { ...fold, steps, generation };
}
const merges = new Map([
  ['append', (state, event) => state.concat(event)],
  ['prepend', (state, event) => event.concat(state)],
  ['replace', (_, event) => event],
]);
const types = new Set(['text','list','table','count','counts']);
const requireThat = (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); };
function valid(type, value) {
  if (type === 'pair') return Array.isArray(value) && value.length === 2 &&
    Number.isSafeInteger(value[0]) && Number.isSafeInteger(value[1]);
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'events' || type === 'transactions') return Array.isArray(value) && value.length > 0 && value.length <= 128 &&
    Array.from(value).every(e => Array.isArray(e) && e.length >= 1 && e.length <= 3 &&
      valid('text', e[0]) && e[0].length > 0 && (e.length < 2 || valid('text', e[1])) &&
      (e.length < 3 || Number.isSafeInteger(e[2])));
  if (type === 'observations') return Array.isArray(value) && value.length <= 128 &&
    Array.from(value).every(row => Array.isArray(row) && row.length <= 128 &&
      Array.from(row).every(x => valid('text', x) || (Array.isArray(x) && x.length === 2 &&
        valid('text', x[0]) && Number.isSafeInteger(x[1]))));
  if (type === 'stream') return valid('table', value) && value.length >= 2;
  if (type === 'history') return valid('table', value);
  if (type === 'text') return typeof value === 'string' && value.length <= 2048;
  if (type === 'count') return Number.isSafeInteger(value) && value >= 0;
  const element = { list: 'text', table: 'list', counts: 'count' }[type];
  return element && Array.isArray(value) && value.length <= 128 &&
    Array.from(value).every(item => valid(element, item));
}
function examples(rows, input, output) {
  requireThat(Array.isArray(rows) && rows.length >= 2 && rows.length <= 256, 'BAD_CASE_COUNT');
  const seen = new Set();
  for (const row of rows) {
    requireThat(valid(input, row?.input) && valid(output, row.output) &&
      JSON.stringify(row).length <= 16384, 'BAD_CASE');
    if (input === 'events' || input === 'transactions') requireThat(row.output.length === row.input.length, 'BAD_HISTORY');
    if (input === 'stream') requireThat(row.output.length === row.input.length - 1, 'BAD_HISTORY');
    seen.add(JSON.stringify(row.input));
  }
  requireThat(seen.size === rows.length, 'DUPLICATE_INPUT');
  return seen;
}

function variants(op) {
  const result = [{ id: op.id, map: false, input: op.input, output: op.output }];
  if (lift.has(op.input) && lift.has(op.output)) {
    result.push({ id: op.id, map: true, input: lift.get(op.input), output: lift.get(op.output) });
  }
  return result;
}

function apply(step, value, library, cost) {
  const op = base.get(step.id) ?? library.get(step.id);
  requireThat(op && !op.revoked, 'REVOKED_DEPENDENCY');
  function one(item) {
    if (op.run) {
      requireThat(cost.operations < cost.limit, 'OPERATION_BUDGET');
      cost.operations++;
      return op.run(item);
    }
    return op.steps.reduce((v, child) => apply(child, v, library, cost), item);
  }
  const out = step.map ? value.map(one) : one(value);
  requireThat(valid(step.output, out) && JSON.stringify(out).length <= 16384, 'VALUE_BUDGET');
  return out;
}

// A stream starts with one initial state followed by ordered event batches.
// Only training supplies observed predecessor states. Verification and execution
// start from the initial state and feed back the actual output at every step.
// Each individual replay must be executable under the public execution
// limit even when the caller has a larger aggregate budget for all rows.
function runProgram(program, input, library, cost) {
  const limit = cost.limit;
  cost.limit = Math.min(limit, cost.operations + 65536);
  try {
    return runRow(program, input, library, cost);
  } finally {
    cost.limit = limit;
  }
}

function runRow(program, input, library, cost) {
  if (program.merge === 'foldSnapshots') return runSnapshots(program, input, library, cost, valueEvaluator(library, cost));
  if (program.merge === 'foldNormalizedHistory') return foldNormalizedHistory(program, input, cost, valueEvaluator(library, cost));
  const body = value => program.steps.reduce((v, s) => apply(s, v, library, cost), value);
  if (!program.merge) return body(input);
  const merge = merges.get(program.merge);
  let state = input[0];
  const history = [];
  for (let i = 1; i < input.length; i++) {
    const merged = merge(state, input[i]);
    requireThat(valid('list', merged), 'VALUE_BUDGET');
    state = body(merged);
    history.push(state);
  }
  requireThat(JSON.stringify(history).length <= 16384, 'VALUE_BUDGET');
  return history;
}

function compile(input, steps, library, merge) {
  requireThat(input === 'stream' ? merges.has(merge) : merge === undefined, 'INVALID_MERGE');
  let size = 0, generation = 1, output = merge ? 'list' : input;
  for (const step of steps) {
    const op = base.get(step.id) ?? library.get(step.id);
    requireThat(op && output === step.input && variants(op).some(v =>
      v.map === step.map && v.input === step.input && v.output === step.output), 'INVALID_PROGRAM');
    output = step.output;
    size += op.size;
    generation = Math.max(generation, op.generation + 1);
  }
  requireThat(size <= 32 && generation <= 8, 'PROGRAM_BUDGET');
  if (merge) {
    requireThat(output === 'list' && steps.length, 'INVALID_REDUCER');
    return { id: hash({ input, steps, merge }), input, output: 'history', merge, steps, size, generation };
  }
  return { id: hash({ input, steps }), input, output, steps, size, generation };
}

function selectPrograms(active, masses, endType, recurrent) {
  return active.filter(op => op.merge ? recurrent :
    op.generation < 8 && variants(op).some(step => step.output === endType ||
      (step.output !== 'count' && step.output !== 'counts')))
    .sort((a, b) => masses.get(b.id) - masses.get(a.id));
}

// Keep the comparison arms' original queue order and exact replay semantics.
function* baselineSteps(queue, moves, replay, guided) {
  for (let i = 0; i < queue.length; i++) {
    if (guided && i > 0) {
      let best = i;
      for (let j = i + 1; j < queue.length; j++) {
        if (queue[j].priority > queue[best].priority) best = j;
      }
      [queue[i], queue[best]] = [queue[best], queue[i]];
    }
    const state = queue[i];
    for (const step of i === 0 ? [...replay, ...moves] : moves) {
      if (state.type === step.input) yield { state, step };
    }
  }
}

// A fixed competitor can exploit the current examples without a library.
// Rank intermediate vectors by overlap with the requested values. Counts
// also supply a length goal before the terminal projection.
function goalScore(value, goal) {
  if (typeof goal === 'number') {
    const n = Array.isArray(value) ? value.length : value;
    return typeof n === 'number' ? 1 / (1 + Math.abs(n - goal)) : 0;
  }
  if (Array.isArray(goal) && goal.length && typeof goal[0] === 'number') {
    return Array.isArray(value) ? goal.reduce((n,g,i) => n + goalScore(value[i],g), 0) /
      Math.max(goal.length, value.length) : 0;
  }
  const tokens = v => Array.isArray(v) ? v.flat() : typeof v === 'string' ? v.split(',') : [];
  const remaining = new Map();
  const expected = tokens(goal), actual = tokens(value);
  for (const item of expected) remaining.set(item, (remaining.get(item) ?? 0) + 1);
  let matched = 0;
  for (const item of actual) {
    if (remaining.get(item)) {
      matched++;
      remaining.set(item, remaining.get(item) - 1);
    }
  }
  return (2 * matched + 1) / (1 + expected.length + actual.length);
}

export function createKnowledgeCompiler({ scope, currentScope, publicKey, privateKey, snapshot, expectedHead }) {
  requireThat(typeof scope === 'string' && scope && typeof currentScope === 'function' && publicKey, 'MISSING_AUTHORITY');
  let querying = false;
  const live = () => {
    requireThat(!querying, 'REENTRANT_ORACLE');
    requireThat(currentScope() === scope, 'STALE_AUTHORITY');
  };
  live();
  if (privateKey) {
    const challenge = hash({ scope });
    requireThat(verifyDomainDigest(domain, challenge, signDomainDigest(domain, challenge, privateKey, publicKey),
      publicKey).valid, 'WRONG_SIGNER');
  }
  const library = new Map();
  let pending;
  if (snapshot) {
    const { body, signature } = structuredClone(snapshot);
    requireThat(body?.scope === scope && expectedHead === hash(body) &&
      verifyDomainDigest(domain, expectedHead, signature, publicKey).valid, 'UNTRUSTED_SNAPSHOT');
    for (const entry of body.entries) {
      const built = entry.merge === 'foldSnapshots' ? compileSnapshots(entry.rules, library)
        : entry.merge === 'foldNormalizedHistory' ? linkFold(compileFold(entry.input, entry.rules), library)
        : compile(entry.input, entry.steps, library, entry.merge);
      requireThat(entry.id === built.id && !library.has(entry.id) &&
        (entry.revoked || built.steps.every(s => !library.get(s.id)?.revoked)), 'INVALID_DEPENDENCY');
      library.set(entry.id, { ...entry, ...built });
    }
  }

  function checkpoint() {
    live();
    requireThat(privateKey, 'READ_ONLY');
    const body = { scope, entries: structuredClone([...library.values()]) };
    const head = hash(body);
    const signature = signDomainDigest(domain, head, privateKey, publicKey);
    requireThat(verifyDomainDigest(domain, head, signature, publicKey).valid, 'WRONG_SIGNER');
    return { body, head, signature };
  }

  function solve({ input, output, training, oracle, normalization = false, budget = 256, mode = 'selected', capacity = 6, guided = false, simpleFirst = false, schedule = guided ? 'balanced' : 'cost' }) {
    live();
    pending = undefined;
    const recurrent = input === 'stream' && output === 'history';
    const transactions = input === 'transactions' && output === 'observations';
    const events = transactions || (input === 'events' && output === 'observations');
    const numeric = input === 'pair' && output === 'integer';
    requireThat((numeric || events || recurrent || (types.has(input) && types.has(output))) &&
      ['static','exact','all','selected'].includes(mode), 'BAD_TASK');
    requireThat(Number.isSafeInteger(budget) && budget > 0 && budget <= 4096 &&
      Number.isSafeInteger(capacity) && capacity > 0 && capacity <= 128, 'BAD_BUDGET');
    requireThat(['cost','balanced','estimated'].includes(schedule), 'BAD_SCHEDULE');
    const seenInputs = examples(training, input, output);
    if (oracle) training = structuredClone(training);
    const goals = recurrent || events ? training.flatMap(row => row.output) : training.map(row => row.output);
    requireThat(goals.length <= 512, 'TRANSITION_BUDGET');
    const target = JSON.stringify(goals);
    const start = training.map(row => row.input);
    const endType = recurrent ? 'list' : output;
    const cost = { attempts: 0, operations: 0, limit: budget * 256 };
    const active = [...library.values()].filter(op => !op.revoked && (transactions
      ? op.input === 'events' || op.input === 'transactions' : events
      ? op.input === 'events' || (op.input === 'pair' && op.generation < 8)
      : numeric ? op.input === 'pair' : op.input !== 'events' && op.input !== 'pair' && op.input !== 'transactions'));
    const context = input + '->' + output;
    const masses = mode === 'selected' ? new Map(active.map(op => [op.id, programMass(op, context, library)])) : undefined;
    const pool = masses ? selectPrograms(active, masses, endType, recurrent || events)
      : mode === 'all' ? active : [];
    const exposed = new Set();
    const charges = mode === 'selected' ? new Map() : undefined;
    function charge(id, operationsBefore) {
      if (!charges) return;
      const meter = charges.get(id) ?? { attempts: 0, operations: 0 };
      meter.attempts++;
      meter.operations += cost.operations - operationsBefore;
      charges.set(id, meter);
    }
    const moves = [...pool.filter(op => !op.merge), ...(numeric ? scalar : primitive)].flatMap(variants);
    // Prefer a one-instruction terminal projection over an equally fitting
    // macro. No extra candidate budget or validation feedback is available.
    if (simpleFirst) {
      const rank = step => step.output === endType && base.has(step.id) ? 0 : 1;
      moves.sort((a, b) => rank(a) - rank(b));
    }
    const replay = !events && !recurrent && mode === 'exact' ? active.filter(op => op.input === input && op.output === output)
      .map(op => variants(op)[0]) : [];
    const prior = recurrent || events ? (mode === 'exact' ? active : pool).filter(op => op.merge && op.input === input) : [];
    const queue = [];
    const seen = new Set();
    let stored = 0;
    function seed(values, type, merge) {
      const key = type + JSON.stringify(values);
      if (seen.has(key)) return;
      seen.add(key);
      stored += key.length;
      queue.push({ values, type, steps: [], size: 0, merge, priority: 1 });
    }
    if (recurrent) {
      for (const [name, combine] of merges) {
        const values = training.flatMap(row => row.output.map((_, i) =>
          combine(i ? row.output[i - 1] : row.input[0], row.input[i + 1])));
        if (values.every(v => valid('list', v))) seed(values, 'list', name);
      }
    } else seed(start, input);
    requireThat(stored <= 4_000_000 || !recurrent, 'STATE_BUDGET');
    const witnesses = [];
    function query(x, length, candidates) {
      requireThat(typeof oracle === 'function', 'AMBIGUOUS_REWRITE');
      requireThat(witnesses.length < 32, 'ORACLE_BUDGET');
      let answer;
      querying = true;
      try { answer = structuredClone(oracle(structuredClone(x))); }
      catch { requireThat(false, 'ORACLE_UNAVAILABLE'); }
      finally { querying = false; }
      live();
      requireThat(valid(output, answer), 'ORACLE_MISMATCH');
      seenInputs.add(JSON.stringify(x));
      witnesses.push({ length, candidates, inputHash: hash(x), outputHash: hash(answer) });
      return answer;
    }
    const metrics = () => ({ ...(witnesses.length ? { witnesses: structuredClone(witnesses) } : {}), attempts: cost.attempts, operations: cost.operations,
      states: seen.size, accessible: pool.length + replay.length + (mode === 'exact' ? prior.length : 0), active: active.length });
    const submit = program => {
      live();
      pending = { program, seenInputs, exposed, charges, context, trainingHash: hash(training), witnesses };
      return { ok: true, program: structuredClone(program), ...metrics() };
    };
    const matching = [];
    for (const op of prior) {
      if (cost.attempts >= budget) return { ok: false, reason: 'SEARCH_BUDGET', ...metrics() };
      cost.attempts++;
      exposed.add(op.id);
      const before = cost.operations;
      try {
        if (training.every(row => JSON.stringify(runProgram(op, row.input, library, cost)) === JSON.stringify(row.output))) {
          if (op.merge === 'foldNormalizedHistory' || transactions) matching.push(op);
          else if (!matching.length) return { ...submit(compile(input, op.steps, library, op.merge)), replayed: true };
        }
      } catch (e) {
        if (['UNKNOWN_EVENT','UNOBSERVED_TRANSITION','INCOMPATIBLE_INITIAL_STATE','VALUE_BUDGET'].includes(e.code)) continue;
        if (e.code === 'OPERATION_BUDGET') return { ok: false, reason: e.code, ...metrics() };
        throw e;
      } finally {
        charge(op.id, before);
      }
    }
    if (matching.length || events || (recurrent && normalization)) {
      try {
        const parents = pool.filter(op => op.input === 'pair');
        const expressions = [...parents.map(op => op.id), ...binary.keys()];
        const evaluate = valueEvaluator(library, cost);
        const lastTick = new Map();
        const combine = (id,x,y) => {
          const before = cost.operations;
          try { return evaluate(id,x,y); }
          finally {
            if (charges && library.has(id)) {
              exposed.add(id);
              if (lastTick.get(id) === cost.attempts) charges.get(id).operations += cost.operations - before;
              else { charge(id, before); lastTick.set(id, cost.attempts); }
            }
          }
        };
        if (transactions) {
          const fits = matching.length ? matching : discoverSnapshots(training, pool, library, cost, budget,
            [...binary.keys()], combine, (id, before) => {
              exposed.add(id);
              charge(id, before.operations);
              if (charges) charges.get(id).attempts += cost.attempts - before.attempts - 1;
            });
          const winner = resolveFolds(fits, cost, combine, query, (p,x) => runProgram(p, x, library, cost));
          if (winner) return { ...submit(compileSnapshots(winner.rules, library)), replayed: matching.length > 0 };
          return { ok: false, reason: 'EXHAUSTED', ...metrics() };
        }
        const fits = matching.length === 0 ? discoverFold(input, training, cost, budget, expressions, combine)
          : recurrent && normalization && mode !== 'exact' ? challengeStreams(matching, training, cost, budget) : matching;
        const winner = resolveFolds(fits, cost, combine, query);
        if (winner) {
          const program = linkFold(compileFold(input, winner.rules), library);
          return { ...submit(program), replayed: matching.some(op => op.id === winner.id) };
        }
      } catch (e) {
        if (['OPERATION_BUDGET','SEARCH_BUDGET','HYPOTHESIS_BUDGET','AMBIGUOUS_REWRITE',
          'ORACLE_BUDGET','ORACLE_MISMATCH','ORACLE_UNAVAILABLE','UNRESOLVED_REWRITE'].includes(e.code)) return { ok: false, reason: e.code, ...metrics() };
        throw e;
      }
      if (events) return { ok: false, reason: cost.attempts >= budget ? 'SEARCH_BUDGET' : 'EXHAUSTED', ...metrics() };
    }
    // Both queues share the same vector deduplication, budget and verifier.
    const search = masses ? weightedSteps(queue, moves, masses, capacity, schedule)
      : baselineSteps(queue, moves, replay, guided);
    for (const { state, step, bits } of search) {
      const learned = library.get(step.id);
      const size = state.size + (learned?.size ?? 1);
      if (size > 32 || learned?.generation >= 8) continue;
      if (cost.attempts >= budget) return { ok: false, reason: 'SEARCH_BUDGET', ...metrics() };
      cost.attempts++;
      if (learned) exposed.add(step.id);
      const before = cost.operations;
      let values;
      try {
        values = state.values.map(v => apply(step, v, library, cost));
      } catch (e) {
        if (e.code === 'VALUE_BUDGET') continue;
        if (e.code === 'OPERATION_BUDGET') return { ok: false, reason: e.code, ...metrics() };
        throw e;
      } finally {
        if (learned) charge(step.id, before);
      }
      const encoded = JSON.stringify(values);
      const steps = [...state.steps, step];
      if (step.output === endType && encoded === target) {
        return submit(compile(input, steps, library, state.merge));
      }
      if (learned && mode === 'exact') continue;
      const key = step.output + encoded;
      if (seen.has(key)) continue;
      stored += key.length;
      if (stored > 4_000_000) return { ok: false, reason: 'STATE_BUDGET', ...metrics() };
      seen.add(key);
      if (guided && (step.output === 'count' || step.output === 'counts')) continue;
      const agreement = guided ? values.reduce((sum, v, j) => sum + goalScore(v, goals[j]), 0) : 0;
      const priority = guided ? agreement / values.length - 0.04 * steps.length - 0.01 * size : 0;
      // One bit per unmet observation, fractional for partial overlap.
      // This is a frontier heuristic. It never earns library credit.
      const remaining = guided && masses ? values.length - agreement : 0;
      queue.push({ values, type: step.output, steps, size, priority, bits, remaining, merge: state.merge });
    }
    return { ok: false, reason: 'EXHAUSTED', ...metrics() };
  }

  // One submitted program per solve. Validation cannot guide further search.
  function verify(id, checks, { learn = true } = {}) {
    live();
    const proposal = pending;
    pending = undefined;
    requireThat(proposal && proposal.program.id === id, 'NO_PENDING_PROGRAM');
    const { program, seenInputs, exposed, charges, context, trainingHash } = proposal;
    const heldOut = examples(checks, program.input, program.output);
    requireThat([...heldOut].every(v => !seenInputs.has(v)), 'LEAKED_CASE');
    const cost = { operations: 0, limit: 1_000_000 };
    for (const row of checks) {
      let actual;
      try {
        actual = runProgram(program, row.input, library, cost);
      } catch (e) {
        if (['UNKNOWN_EVENT','INCOMPATIBLE_INITIAL_STATE','UNOBSERVED_TRANSITION','VALUE_BUDGET', 'OPERATION_BUDGET'].includes(e.code)) return { ok: false, operations: cost.operations };
        throw e;
      }
      if (JSON.stringify(actual) !== JSON.stringify(row.output)) return { ok: false, operations: cost.operations };
    }
    if (learn) {
      live();
      requireThat(privateKey, 'READ_ONLY');
      const used = new Set(program.steps.map(s => s.id));
      const admit = (program.merge || program.input === 'pair' || program.steps.length > 1) && !library.has(id);
      const verificationHash = hash(checks);
      const creditCases = charges && admit ? checks.map(row => hash([row.input, row.output])) : undefined;
      requireThat(!admit || library.size < 128, 'LIBRARY_FULL');
      const existing = library.get(id);
      requireThat(!existing?.revoked, 'REVOKED_PROGRAM');
      // A reused reducer also exposed its latest examples to synthesis.
      // Never accept them as independent AST checks on that same reducer.
      if (existing?.merge === 'foldNormalizedHistory') {
        const hashes = new Set(existing.inputHashes);
        for (const value of [...seenInputs, ...heldOut]) hashes.add(hash(value));
        requireThat(hashes.size <= 16384, 'EVIDENCE_BUDGET');
        existing.inputHashes = [...hashes];
      }
      for (const key of exposed) {
        const entry = library.get(key);
        entry.exposures++;
        if (used.has(key) || key === id) entry.hits++;
        const meter = charges?.get(key);
        if (meter) {
          const selection = entry.selection ??= {};
          const stats = selection[context] ??= { trials: 0, attempts: 0, uses: 0, operations: 0 };
          stats.trials++;
          stats.attempts += meter.attempts;
          stats.operations += meter.operations;
          stats.uses += key === id ? 1 : program.steps.filter(step => step.id === key).length;
          // Only new, verified consumers pay down probation. A one-call
          // alias, a replay or recycled evidence cannot earn another bit.
          if (admit && used.has(key) && (program.merge || program.steps.length > 1)) {
            const credits = stats.credits ??= [];
            const repeated = credits.some(ref => {
              const child = library.get(ref);
              return child.trainingHash === trainingHash || child.verificationHash === verificationHash ||
                child.creditCases?.some(digest => creditCases.includes(digest));
            });
            if (!repeated) credits.push(id);
          }
        }
      }
      if (admit) library.set(id, { ...program, hits: 0, exposures: 0, revoked: false,
        trainingHash, verificationHash, checked: checks.length,
        ...(creditCases ? { creditCases } : {}),
        ...(proposal.witnesses.length ? { witnesses: proposal.witnesses } : {}),
        ...(program.rules ?
          { inputHashes: [...seenInputs, ...heldOut].map(value => hash(value)) } : {}) });
    }
    return { ok: true, operations: cost.operations };
  }

  // Host-only data transformations. No source evaluation or external effects.
  function execute(id, input) {
    live();
    const program = library.get(id);
    requireThat(program && !program.revoked, 'UNAVAILABLE_PROGRAM');
    requireThat(valid(program.input, input) && JSON.stringify(input).length <= 16384, 'BAD_INPUT');
    const cost = { operations: 0, limit: 65536 };
    const output = runProgram(program, input, library, cost);
    live();
    return { output, operations: cost.operations };
  }

  function emitTransform(id, { source, symbol, checks }) {
    live();
    const program = library.get(id);
    requireThat(program && !program.revoked, 'UNAVAILABLE_PROGRAM');
    requireThat(program.input === 'stream' && program.merge === 'foldNormalizedHistory', 'UNSUPPORTED_TRANSFORM');
    const probes = examples(checks, 'stream', 'history');
    requireThat([...probes].every(value => !program.inputHashes.includes(hash(value))), 'LEAKED_CASE');
    const cost = { operations: 0, limit: 1_000_000 };
    for (const row of checks) {
      const out = runProgram(program, row.input, library, cost);
      requireThat(JSON.stringify(out) === JSON.stringify(row.output), 'TRANSFORM_MISMATCH');
    }
    const result = emitHistoryTransform(program, source, symbol, checks);
    live();
    return result;
  }

  function analyzeHistories(id, training, checks) {
    live();
    const program = library.get(id);
    requireThat(program?.input === 'stream' && program.merge && !program.revoked, 'UNAVAILABLE_PROGRAM');
    for (const rows of [training, checks]) {
      requireThat(Array.isArray(rows) && rows.length >= 2 && rows.length <= 64, 'BAD_CASE_COUNT');
      for (const triple of rows) {
        requireThat(valid('table', triple) && triple.length === 3 &&
          JSON.stringify(triple).length <= 4096, 'BAD_HISTORY');
      }
    }
    const cost = { operations: 0, limit: 1_000_000 };
    const report = observeHistories(id, training, checks, stream => runProgram(program, stream, library, cost));
    live();
    return { ...report, operations: cost.operations };
  }

  function revoke(id) {
    live();
    requireThat(privateKey && library.has(id), 'NOT_REVOCABLE');
    pending = undefined;
    const blocked = [];
    for (const op of library.values()) {
      if (!op.revoked && (op.id === id || op.steps.some(s => library.get(s.id)?.revoked))) {
        op.revoked = true;
        blocked.push(op.id);
      }
    }
    return blocked;
  }
  return { solve, verify, execute, emitTransform, analyzeHistories, checkpoint, revoke };
}
