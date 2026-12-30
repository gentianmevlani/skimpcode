// A reference in a compressed AST is one node, even for a large dependency.
// Each distinct verified downstream program pays down one bit of probation.
// Raw hits, repeated checks and unverified proposals never change this prior.
export function programMass(op, context, library) {
  const nodes = op.rules ? op.size :
    Number(!!op.merge) + op.steps.reduce((n, step) => n + 1 + Number(step.map), 0);
  let mass = 1 / (1 + nodes);
  for (const id of new Set(op.selection?.[context]?.credits)) {
    const child = library.get(id);
    if (child && !child.revoked && child.steps.some(step => step.id === op.id)) mass *= 2;
    if (mass >= 1) return 1;
  }
  return mass;
}

// A soft mass budget for probationary instructions per input type. Every
// compatible move retains positive probability, even in a large library.
function alphabet(moves, masses, capacity) {
  const types = new Map();
  for (const step of moves) {
    if (!types.has(step.input)) types.set(step.input, []);
    types.get(step.input).push({ step, mass: masses.get(step.id) ?? 1 });
  }
  for (const edges of types.values()) {
    const probation = edges.reduce((n, e) => n + (e.mass < 1 ? e.mass : 0), 0);
    const scale = probation > capacity ? capacity / probation : 1;
    let total = 1; // stop symbol
    for (const edge of edges) {
      if (edge.mass < 1) edge.mass *= scale;
      total += edge.mass;
    }
    for (const edge of edges) edge.bits = Math.log2(total / edge.mass);
    edges.sort((a, b) => a.bits - b.bits);
  }
  return types;
}

// Merge the sorted outgoing edges of all discovered states with one heap
// cursor per state. Optional estimated remaining cost is local to that
// frontier and never changes the path probability. Stable state
// order and stable instruction order make the budget cutoff reproducible.
const byCost = (a, b) => a.cost < b.cost || (a.cost === b.cost &&
  (a.state.priority > b.state.priority || (a.state.priority === b.state.priority && a.order < b.order)));

const byGoal = (a, b) => a.state.priority > b.state.priority ||
  (a.state.priority === b.state.priority && byCost(a, b));

function* frontier(queue, types, before, estimated = false) {
  const heap = [];
  function schedule(state, order, edges, index) {
    if (!edges?.[index]) return;
    const bits = (state.bits ?? 0) + edges[index].bits;
    // Bounded Levin-style priority log2(time / prior). One tick applies
    // one instruction to a full vector. Expanded operations have a separate
    // hard meter in the interpreter, including all nested macro calls.
    const cost = bits + Math.log2(state.steps.length + 1) + (estimated ? (state.remaining ?? 0) : 0);
    const cursor = { state, order, edges, index, bits, cost };
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(cursor, heap[parent])) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = cursor;
  }
  let next = 0;
  while (next < queue.length || heap.length) {
    while (next < queue.length) {
      const state = queue[next];
      schedule(state, next++, types.get(state.type), 0);
    }
    if (!heap.length) break;
    const { state, order, edges, index, bits } = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (2 * i + 1 < heap.length) {
        let child = 2 * i + 1;
        if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child++;
        if (!before(heap[child], last)) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    schedule(state, order, edges, index + 1);
    yield { state, step: edges[index].step, bits };
  }
}

// Fairly dovetail two best-first enumerators over the same typed states.
// A cursor consumes its turn only on an unseen edge. Both orderings pay
// the same macro costs. The second consults observed goal progress first.
export function* weightedSteps(queue, moves, masses, capacity, schedule = 'cost') {
  const types = alphabet(moves, masses, capacity);
  if (schedule !== 'balanced') return yield* frontier(queue, types, byCost, schedule === 'estimated');
  const orders = [frontier(queue, types, byCost), frontier(queue, types, byGoal)];
  const visited = new WeakMap();
  for (let turn = 0; ; turn = 1 - turn) {
    const order = orders[turn];
    let candidate;
    do {
      candidate = order.next();
      if (candidate.done) return;
    } while (visited.get(candidate.value.state)?.has(candidate.value.step));
    const { state, step } = candidate.value;
    if (!visited.has(state)) visited.set(state, new Set());
    visited.get(state).add(step);
    yield candidate.value;
  }
}
