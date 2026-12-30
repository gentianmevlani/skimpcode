import { readFileSync, mkdirSync, writeFileSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { capture, digest, verified, signatures } from './memory.mjs';
import { compile, validate } from './compiler.mjs';
import { repairLayout } from './solve.mjs';

// Stable topological ordering for explicitly required precedences. Never invent
// missing nodes or reorder unconstrained content into a predefined page.
export function constrain(brief, program, { before = [], columns } = {}) {
  validate(brief, program.tree);
  const next = structuredClone(program);
  const pending = [...next.tree.order],
    order = [];
  for (const pair of before)
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((k) => pending.includes(k)))
      throw Error('Unknown section');
  while (pending.length) {
    const i = pending.findIndex((k) => !before.some(([a, b]) => b === k && pending.includes(a)));
    if (i < 0) throw Error('Cyclic section order');
    order.push(...pending.splice(i, 1));
  }
  next.tree.order = order;
  if (columns !== undefined) next.tree.columns = columns;
  validate(brief, next.tree);
  return next;
}

// Trusted local persistence. Verify digests on load and always rerender on retrieval.
// Never write a provider credential or the original brief to the portable index.
export function createFrontendMemory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function list() {
    const entries = [];
    for (const file of readdirSync(directory).sort()) {
      if (!/^[a-f0-9]{64}\.islx\.gz$/.test(file)) continue;
      const payload = JSON.parse(gunzipSync(readFileSync(join(directory, file))));
      const {
        entry: { record, hash },
        start,
        first,
        baseline,
        repeat,
      } = payload;
      if (
        hash !== file.slice(0, 64) ||
        digest(record) !== hash ||
        !record.admitted ||
        !verified(first.result) ||
        !verified(repeat.result) ||
        ![start, baseline].every((r) => signatures(r).includes(record.trigger)) ||
        digest([start, first.result, baseline, repeat.result]) !== record.evidence
      )
        throw Error('Invalid layout evidence');
      entries.push(payload.entry);
    }
    return entries;
  }
  async function promote(input) {
    const result = await capture(input);
    if (result.entry.record.admitted) {
      const { entry, start, first, baseline, repeat } = result;
      const target = join(directory, entry.hash + '.islx.gz'),
        tmp = target + '.' + randomUUID();
      const payload = {
        entry,
        start,
        baseline,
        first: { result: first.result },
        repeat: { result: repeat.result },
      };
      writeFileSync(tmp, gzipSync(JSON.stringify(payload)), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, target);
    }
    return result;
  }
  async function solve({
    brief,
    program,
    constraints,
    check,
    review,
    limit,
    frontier,
    holdout,
    independent,
    observe,
  }) {
    const solution = await repairLayout({
      brief,
      program: constrain(brief, program, constraints),
      check,
      review,
      limit,
      observe,
      index: list(),
    });
    if (solution.passed || !frontier || !signatures(solution.facts).length) return solution;
    if (!holdout || !independent) throw Error('Frontier promotion requires a separate replay');
    const result = await promote({
      source: { brief, program: solution.program },
      holdout,
      check,
      independent,
      frontier,
    });
    if (!result.entry.record.admitted) return { ...solution, escalation: result.entry };
    const html = compile(brief, result.first.next);
    const facts = await check(html, brief);
    if (!verified(facts)) return { ...solution, escalation: result.entry };
    const event = {
      origin: 'frontier',
      accepted: true,
      op: result.proposal.op,
      program: result.first.next,
      html,
      facts,
    };
    await observe?.(event);
    return {
      passed: true,
      program: event.program,
      html,
      facts,
      history: [...solution.history, event],
      escalation: result.entry,
    };
  }
  return { promote, list, solve };
}
