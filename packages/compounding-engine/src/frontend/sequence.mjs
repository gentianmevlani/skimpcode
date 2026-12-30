// Order is part of the content address. Never rank steps individually.
import { compile, applyAtomic } from './compiler.mjs';
import { digest, verified, signatures, retrieve } from './memory.mjs';

function scope(facts) {
  if (!facts?.views?.length) throw Error('Empty proof scope');
  const widths = new Set();
  return facts.views.map((v) => {
    if (!Number.isInteger(v.width) || v.width <= 0 || widths.has(v.width) || !v.states.length)
      throw Error('Invalid proof scope');
    widths.add(v.width);
    for (const { proof: p } of v.states) {
      const status = p.verdict === 'VERIFIED' ? 'unsat' : p.verdict === 'FALSIFIED' ? 'sat' : null;
      if (!status || p.z3 !== status || p.cvc5 !== status) throw Error('Inconclusive dual-solver evidence');
    }
    return [v.width, ...v.states.map((s, i) => s.state ?? i)];
  });
}
function advances(before, after, first, next) {
  const reduced = after.length < before.length && after.every((e) => before.includes(e));
  const pivot =
    !after.includes(first) &&
    !before.includes(next) &&
    after.includes(next) &&
    after.every((e) => e === next || before.includes(e));
  return after.includes(next) && (reduced || pivot);
}
const legal = (index, { op, trigger }) => retrieve(index, [trigger], [], true).some((r) => r.op === op);
function valid(record, index) {
  return (
    record?.kind === 'ISLX.SequenceOp/1' &&
    record.steps?.length === 2 &&
    new Set(record.steps.map((s) => s.op)).size === 2 &&
    record.steps.every((s) => legal(index, s)) &&
    record.pre.includes(record.steps[0].trigger) &&
    advances(record.pre, record.mid, record.steps[0].trigger, record.steps[1].trigger)
  );
}

// Capture replays an admitted pair on the source. It never promotes new atoms.
export async function captureSequence({ brief, program, index, steps, check }) {
  if (steps.length !== 2 || steps[0].op === steps[1].op || !steps.every((s) => legal(index, s)))
    throw Error('Expected two distinct admitted operations');
  const evidence = [];
  let candidate = program;
  for (let i = 0; i <= 2; i++) {
    if (i) candidate = applyAtomic(brief, candidate, steps[i - 1].op);
    const html = compile(brief, candidate);
    const facts = await check(html);
    const shape = scope(facts);
    if (i && digest(shape) !== digest(evidence[0].shape)) throw Error('Scope changed during capture');
    evidence.push({ shape, html: digest(html), errors: signatures(facts), passed: verified(facts) });
  }
  const [a, b, c] = evidence;
  const record = {
    kind: 'ISLX.SequenceOp/1',
    steps: steps.map(({ op, trigger }) => ({ op, trigger })),
    pre: a.errors,
    mid: b.errors,
    widths: a.shape.map((s) => s[0]),
    source: digest(evidence),
  };
  if (a.passed || b.passed || !c.passed || !valid(record, index))
    throw Error('Unverified sequence or missing causal transition');
  return { record, hash: digest(record) };
}

export async function repairSequence({ brief, program, index, entry, check, limit = 4 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw Error('Invalid operation budget');
  const { record, hash } = entry;
  if (hash !== digest(record) || !valid(record, index)) throw Error('Invalid sequence');
  const original = compile(brief, program),
    before = await check(original),
    shape = scope(before);
  const history = [],
    initial = signatures(before);
  const rollback = (reason) => ({ accepted: false, reason, program, html: original, facts: before, history });
  if (verified(before)) return rollback('already verified');
  if (
    digest(shape.map((s) => s[0])) !== digest(record.widths) ||
    !record.pre.every((e) => initial.includes(e)) ||
    record.steps.some((s) => program.edits.includes(s.op))
  )
    return rollback('guard mismatch');
  // Both attempts start from the same immutable draft. Even rejected steps cost budget.
  for (const transpose of [false, true]) {
    if (history.length + 2 > limit) return rollback('budget');
    const pair = transpose ? [record.steps[1], record.steps[0]] : record.steps;
    if (!initial.includes(pair[0].trigger)) return rollback('no reverse trigger');
    let candidate = program;
    for (const [i, { op, trigger }] of pair.entries()) {
      candidate = applyAtomic(brief, candidate, op);
      const html = compile(brief, candidate),
        facts = await check(html);
      const step = { op, trigger, transpose, errors: signatures(facts), passed: verified(facts) };
      history.push(step);
      if (digest(scope(facts)) !== digest(shape)) return rollback('scope changed');
      if (step.passed)
        return {
          accepted: true,
          reason: i ? 'pair verified' : 'prefix verified',
          program: candidate,
          html,
          facts,
          history,
        };
      if (i === 0 && !advances(initial, step.errors, trigger, pair[1].trigger)) {
        step.blocked = true;
        break;
      }
    }
  }
  return rollback('no verified path');
}
