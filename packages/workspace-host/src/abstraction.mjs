import { createHash, randomUUID } from 'node:crypto';

const MAX_PATTERNS = 64;
const MAX_EXAMPLES = 8;

// All fitting uses exact integer arithmetic. Leave at least one observation
// beyond the points needed for interpolation, including on each branch.
function signedTerm(n) {
  return n < 0n ? ' - ' + (-n) : ' + ' + n;
}

function polynomial(points, quadratic = false) {
  if (points.length < (quadratic ? 4 : 3)) return null;
  const [[x, y], [u, v], [w, z]] = points;
  const dx = u - x;
  const dy = v - y;
  let a = 0n;
  if (quadratic) {
    const numerator = (z - v) * dx - dy * (w - u);
    const denominator = dx * (w - u) * (w - x);
    if (numerator % denominator) return null;
    a = numerator / denominator;
  }
  if (dy % dx) return null;
  const b = dy / dx - a * (x + u);
  const c = y - (a * x + b) * x;
  if (![a, b, c].every(n => Number.isSafeInteger(Number(n))) ||
      points.some(([input, output]) => (a * input + b) * input + c !== output)) return null;
  if (!a) return 'result.value == input.x * ' + b + signedTerm(c);
  const linear = b ? signedTerm(b) + ' * input.x' : '';
  return 'result.value == input.x * input.x * ' + a + linear + (c ? signedTerm(c) : '');
}

function inferContract(examples) {
  const points = examples.map(([x, y]) => [BigInt(x), BigInt(y)]).sort(([a], [b]) => Number(a - b));
  const preconditions = ['input.x >= ' + points[0][0], 'input.x <= ' + points.at(-1)[0]];
  const single = polynomial(points) ?? polynomial(points, true);
  if (single) return { preconditions, postconditions: [single] };

  let split = null;
  for (let i = 3; i <= points.length - 3; i++) {
    const cutoff = points[i - 1][0];
    if (points[i][0] !== cutoff + 1n) continue;
    const left = polynomial(points.slice(0, i));
    const right = polynomial(points.slice(i));
    if (!left || !right) continue;
    if (split) return null;
    split = [
      '(input.x <= ' + cutoff + ') implies (' + left + ')',
      '(input.x > ' + cutoff + ') implies (' + right + ')',
    ];
  }
  return split ? { preconditions, postconditions: split } : null;
}

export class AbstractionObserver {
  #scope;
  #pending;
  #last;
  #patterns = new Map();

  // Reserve adjacency before execution. Failed, skipped or overlapping tasks
  // cannot bridge two unrelated observations.
  begin(scope, conversationId) {
    if (scope !== this.#scope) {
      this.#scope = scope;
      this.#patterns.clear();
      this.#last = null;
    }
    const ticket = { previous: this.#last, conversationId, scope };
    this.#last = null;
    this.#pending = ticket;
    return ticket;
  }

  observe(ticket, step) {
    if (ticket !== this.#pending || !Number.isSafeInteger(step.input) || !Number.isSafeInteger(step.output)) return null;
    this.#pending = null;
    this.#last = step;
    return this.#pair(ticket.previous, step, ticket);
  }

  // A restored observer has no in-flight reservation or previous turn. Only
  // complete pairs can contribute to a fresh fit and a new review.
  static fromPairs(scope, conversationId, pairs) {
    const observer = new AbstractionObserver();
    observer.#scope = scope;
    for (const [first, second] of pairs) observer.#pair(first, second, { conversationId });
    return observer;
  }

  #pair(first, step, ticket) {
    if (!first || first.pin.id === step.pin.id || first.output !== step.input || first.receipt === step.receipt) return null;
    const pins = [first.pin, step.pin];
    const key = createHash('sha256').update(JSON.stringify(pins)).digest('hex');
    let pattern = this.#patterns.get(key);
    if (!pattern) {
      if (this.#patterns.size >= MAX_PATTERNS) this.#patterns.delete(this.#patterns.keys().next().value);
      pattern = { pins, conversationId: ticket.conversationId, examples: new Map() };
      this.#patterns.set(key, pattern);
    }
    // Replaying one observation cannot stand in for several verified pairs.
    // A conflicting result for a known input invalidates the pending review.
    const prior = pattern.examples.get(first.input);
    if (prior) {
      if (prior.output !== step.output) this.#patterns.delete(key);
      return null;
    }
    if (!first.receipt || !step.receipt) return null;
    const receipts = [first.receipt, step.receipt];
    for (const entry of pattern.examples.values()) {
      if (entry.receipts.some(id => receipts.includes(id))) return null;
    }
    const evicting = pattern.examples.size >= MAX_EXAMPLES;
    if (evicting) pattern.examples.delete(pattern.examples.keys().next().value);
    pattern.examples.set(first.input, { output: step.output, receipts });
    ticket.pair = [first, step];
    if (pattern.examples.size < 3) return null;
    const examples = [...pattern.examples].map(([x, value]) => [x, value.output]);
    const normativeContract = inferContract(examples);
    if (!normativeContract) {
      delete pattern.proposal;
      delete pattern.receiptPairs;
      return null;
    }
    // Every distinct pair linked to the conversation changes the signed
    // evidence the user reviews. Other callers can keep a pending proposal
    // only while both its domain and all of its evidence are still current.
    const linked = first.link && first.link.context === step.link?.context;
    if (pattern.proposal && !linked && !evicting &&
        JSON.stringify(pattern.proposal.normativeContract) === JSON.stringify(normativeContract)) return null;
    pattern.receiptPairs = [...pattern.examples.values()].map(value => value.receipts);
    pattern.proposal = {
      proposalId: randomUUID(),
      capabilityId: 'workspace.learned_' + key.slice(0, 20),
      title: first.title + ' then ' + step.title,
      parts: pins.map(p => p.id),
      normativeContract,
      independentTestVectors: examples.map(([input, expected]) => ({ args: [input], expected })),
    };
    return structuredClone(pattern.proposal);
  }

  get(id, conversationId) {
    for (const pattern of this.#patterns.values()) {
      if (pattern.conversationId === conversationId && pattern.proposal?.proposalId === id && id) {
        return structuredClone({ proposal: pattern.proposal, pins: pattern.pins, receiptPairs: pattern.receiptPairs });
      }
    }
    return null;
  }

  // Observed values belong to their original conversation and authority.
  // A project-wide snapshot must never broadcast these examples.
  list(scope) {
    if (scope !== this.#scope) return [];
    return [...this.#patterns.values()].filter(pattern => pattern.proposal)
      .map(({ proposal, pins, receiptPairs }) => structuredClone({ proposal, pins, receiptPairs }));
  }
}
