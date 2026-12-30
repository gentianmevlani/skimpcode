import { compile, applyAtomic } from './compiler.mjs';
import { retrieve, verified, signatures } from './memory.mjs';

// For a coupled failure, follow *newly measured* counterexamples on a private
// candidate. Return the original program unless the whole transaction verifies.
export async function repairTransaction({ brief, program, check, index, limit = 3 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw Error('Invalid operation budget');
  const original = compile(brief, program);
  const before = await check(original);
  const widths = before.views.map((v) => v.width);
  if (!widths.length) throw Error('Empty verification scope');
  const history = [];
  const rollback = { accepted: false, program, html: original, facts: before, history };
  if (verified(before)) return rollback;
  let candidate = program,
    facts = before;
  for (let i = 0; i < limit; i++) {
    const errors = signatures(facts);
    const hit = retrieve(index, errors, candidate.edits, true)[0];
    if (!hit) return rollback;
    candidate = applyAtomic(brief, candidate, hit.op);
    const html = compile(brief, candidate);
    facts = await check(html);
    history.push({ op: hit.op, trigger: hit.trigger, errors: signatures(facts) });
    if (facts.views.length !== widths.length || facts.views.some((v, j) => v.width !== widths[j]))
      return rollback;
    if (verified(facts)) return { accepted: true, program: candidate, html, facts, history };
  }
  return rollback;
}
