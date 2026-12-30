import { createHash } from 'node:crypto';
import { applyAtomic, compile, operations } from './compiler.mjs';
export const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function signatures(result) {
  const issues = new Set();
  for (const { errors, width } of result.views)
    for (const e of errors) {
      let tag = e.replace(/\s*\[.*$/, '').replace(/ contrast .+$/, ' contrast');
      if (e.startsWith('stacked visual below CTA')) tag = 'hero.flow';
      if (/^headline (right|clipped)|^hero>.*headline right/.test(e)) tag = 'headline.overflow';
      if (e.startsWith('primary-cta contrast')) tag = 'action.contrast';
      if (e === 'center headline') tag = 'hero.align';
      if (e.startsWith('CTA above fold')) tag = 'action.fold';
      issues.add((width < 600 ? 'phone' : width < 1024 ? 'tablet' : 'desktop') + '/' + tag);
    }
  return [...issues].sort();
}
export function verified(result) {
  return (
    result?.passed === true &&
    result.views?.length > 0 &&
    result.views.every(
      (v) =>
        v.errors.length === 0 &&
        v.states.length &&
        v.states.every(({ proof: p }) => p.verdict === 'VERIFIED' && p.z3 === 'unsat' && p.cvc5 === 'unsat'),
    )
  );
}
export async function attempt(brief, program, before, op, check) {
  const start = signatures(before);
  if (!start.length) return { accepted: false, reason: 'no actionable evidence' };
  let next;
  try {
    next = applyAtomic(brief, program, op);
  } catch (e) {
    return { accepted: false, reason: e.message };
  }
  const html = compile(brief, next);
  if (html === compile(brief, program)) return { accepted: false, reason: 'unchanged' };
  const result = await check(html),
    end = signatures(result);
  const improved =
    verified(result) ||
    (end.length > 0 &&
      end.length < start.length &&
      end.every((x) => start.includes(x)) &&
      !result.views.some((v) => v.states.some((s) => s.proof.verdict === 'UNPROVEN')));
  return {
    accepted: improved,
    reason: improved ? 'strict reduction' : 'new or unchanged failures',
    next,
    result,
    html,
  };
}
export function retrieve(index, errors, used = [], admittedOnly = true) {
  return index
    .filter(
      ({ record, hash }) =>
        digest(record) === hash &&
        (!admittedOnly || record.admitted === true) &&
        operations.includes(record.op) &&
        !used.includes(record.op) &&
        errors.includes(record.trigger),
    )
    .sort((a, b) => a.record.op.localeCompare(b.record.op))
    .map((x) => x.record);
}
// An injected frontier adapter can be a hosted provider or a recorded Codex proposal.
// The independent run gets a different fixture, fresh contexts and widths.
export async function capture({ source, holdout, check, independent, frontier }) {
  if (digest(source.brief) === digest(holdout.brief) || check === independent)
    throw Error('Independent holdout required');
  const run = async (f, verify) => verify(compile(f.brief, f.program), f.brief);
  const start = await run(source, check);
  if (!signatures(start).length) throw Error('Expected failing input');
  const request = { errors: signatures(start), allowed: operations, edits: source.program.edits };
  const proposal = await frontier(request);
  if (!operations.includes(proposal.op) || !request.errors.includes(proposal.trigger) || !proposal.model)
    throw Error('Invalid repair receipt');
  const first = await attempt(source.brief, source.program, start, proposal.op, (html) =>
    check(html, source.brief),
  );
  const baseline = await run(holdout, independent);
  const repeat = await attempt(holdout.brief, holdout.program, baseline, proposal.op, (html) =>
    independent(html, holdout.brief),
  );
  const admitted =
    verified(first.result) && verified(repeat.result) && signatures(baseline).includes(proposal.trigger);
  const record = {
    trigger: proposal.trigger,
    op: proposal.op,
    model: proposal.model,
    admitted,
    source: digest(source),
    holdout: digest(holdout),
    evidence: digest([start, first.result, baseline, repeat.result]),
  };
  return { entry: { record, hash: digest(record) }, request, proposal, start, first, baseline, repeat };
}
