import ts from 'typescript';
import { check } from './extract.mjs';

// Exercise constants from BOTH implementations. A short random string corpus
// would otherwise miss length guards such as 127 vs 128.
export function boundaryInputs(part, reference, edge) {
  const numbers = new Set([0, 1, -1]);
  const strings = new Set(['', 'item']);
  for (const literal of [...part.literals, ...reference.literals]) {
    if (ts.isNumericLiteral(literal)) {
      const n = Number(literal.text);
      check(Number.isFinite(n), 'UNSUPPORTED_BOUNDARY');
      for (const value of [n - 1, n, n + 1]) {
        numbers.add(value);
        if (Number.isInteger(value) && value >= 0 && value <= 1024) strings.add('x'.repeat(value));
      }
    } else if (ts.isStringLiteral(literal)) strings.add(literal.text);
  }
  const base = part.inputs.map(t => edge(t, 1));
  const probes = [];
  function vary(type, replace) {
    if (type === 'string' || type === 'number' || type === 'boolean') {
      for (const value of type === 'string' ? strings : type === 'number' ? numbers : [true, false]) replace(value);
    } else if (type.array) {
      replace([]);
      vary(type.array, value => replace([value]));
      for (const n of numbers) {
        if (Number.isInteger(n) && n > 1 && n <= 128) {
          replace(Array.from({ length: n }, () => edge(type.array, 1)));
        }
      }
    } else if (type.record) {
      for (const [key, nested] of Object.entries(type.record)) {
        vary(nested, value => replace({ ...edge(type, 1), [key]: value }));
      }
    }
  }
  part.inputs.forEach((type, index) => vary(type, value => {
    check(probes.length < 256, 'BOUNDARY_BUDGET');
    probes.push(base.map((v, i) => i === index ? value : v));
  }));
  return probes;
}

// Runs in the same restricted child as the differential checks. Expand the
// next *observed* call, including calls reached only after earlier failures.
export async function explore(inputs, probes, runPair) {
  const maxDepth = 6, maxRuns = 4096;
  let runs = 0, depth = 0, rejected = 0;
  const covered = new Set();
  for (const args of probes) {
    const pending = [[]];
    while (pending.length) {
      if (++runs > maxRuns) return { exhausted: true };
      const script = pending.pop();
      const sample = { args, script };
      const { original, rewritten, equal } = await runPair(sample);
      if (!equal) return { difference: { sample, original, rewritten } };
      depth = Math.max(depth, script.length);
      if (script.includes('reject')) rejected++;
      const call = original.trace[script.length];
      if (!call || script.length === maxDepth) continue;
      const [index, name] = call;
      const result = inputs[index].ports[name];
      covered.add(index + '.' + name);
      const outcomes = result === 'boolean' ? ['true', 'false', 'reject'] : ['return', 'reject'];
      for (const outcome of outcomes) pending.push([...script, outcome]);
    }
  }
  return { runs, depth, maxDepth, rejected, covered: [...covered], probes: probes.length };
}
