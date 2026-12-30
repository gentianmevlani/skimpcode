import { compile, operations } from './compiler.mjs';
import { attempt, signatures, retrieve, verified } from './memory.mjs';
// All adapters receive data, never generated JS. Prior results are only hints.
// Candidate content is committed only after executable counterexamples decrease.
export async function repairLayout({
  brief,
  program,
  check,
  review,
  index = [],
  admittedOnly = true,
  limit = 4,
  observe = () => {},
}) {
  let html = compile(brief, program);
  let facts = await check(html);
  const history = [],
    used = [];
  const emit = async (event) => {
    history.push(event);
    await observe(event);
  };
  await emit({ program, html, facts, origin: 'planner', accepted: true });
  for (let step = 1; !verified(facts) && step <= limit; step++) {
    const errors = signatures(facts);
    const hit = retrieve(index, errors, [...program.edits, ...used], admittedOnly)[0];
    const choices = operations.filter((o) => !used.includes(o) && !program.edits.includes(o));
    if (!choices.length) break;
    const op = hit?.op ?? (await review({ step, program, errors, choices }));
    used.push(op);
    const edit = await attempt(brief, program, facts, op, check);
    if (edit.accepted) {
      html = edit.html;
      program = edit.next;
      facts = edit.result;
    }
    await emit({
      origin: hit ? 'memory' : 'review',
      op,
      trigger: hit?.trigger,
      accepted: edit.accepted,
      reason: edit.reason,
      html,
      program,
      facts,
      ...(!edit.accepted && edit.result ? { rejected: { html: edit.html, facts: edit.result } } : {}),
    });
  }
  return { program, html, facts, history, passed: verified(facts) };
}
