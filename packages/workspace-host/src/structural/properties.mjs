import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import fc from 'fast-check';
import { boundaryInputs, explore } from './behavior.mjs';
import { check } from './extract.mjs';

function arbitrary(type) {
  if (type === 'void') return fc.constant(null);
  if (type === 'number') return fc.oneof(fc.constantFrom(0, 1, -1, 2147483647, -2147483648, Number.MAX_SAFE_INTEGER), fc.integer());
  if (type === 'string') return fc.oneof(fc.constantFrom('', ' ', '0', 'é', '🚀'), fc.string({ maxLength: 18 }));
  if (type === 'boolean') return fc.boolean();
  if (type.array) return fc.array(arbitrary(type.array), { maxLength: 6 });
  return fc.record(Object.fromEntries(Object.entries(type.record ?? type.ports).map(([k,v]) => [k, arbitrary(v)])));
}

export function edge(type, n) {
  if (type.array) return n === 0 ? [] : [edge(type.array, n), edge(type.array, n)];
  if (type === 'string') return n ? 'item' : '';
  if (type === 'boolean') return Boolean(n);
  if (type === 'number') return n;
  if (type === 'void') return null;
  return Object.fromEntries(Object.entries(type.record ?? type.ports).map(([k,v]) => [k, edge(v,n)]));
}

export async function simulate(fn, inputs, { args, rejectAt, script }, events, identifyFailure = false) {
  const trace = [];
  const values = structuredClone(args);
  for (const [i, type] of inputs.entries()) {
    if (!type.ports) continue;
    values[i] = Object.fromEntries(Object.entries(type.ports).map(([name, result]) => [name, async (...params) => {
      trace.push([i, name, structuredClone(params)]);
      const action = script?.[trace.length - 1];
      const rejected = trace.length === rejectAt || action === 'reject';
      const value = action === 'true' || action === 'false' ? action === 'true' :
        result === 'void' ? undefined : structuredClone(args[i][name]);
      events?.push({ port: i, name, args: trace.at(-1)[2],
        outcome: rejected ? 'reject' : result === 'boolean' ? String(value) : 'return' });
      if (rejected) throw new Error('Injected port rejection' + (identifyFailure ? ' ' + trace.length : ''));
      return value;
    }]));
  }
  try {
    return { returned: await fn(...values), trace };
  } catch (error) {
    return { rejected: error instanceof Error ? [error.name, error.message] : error, trace };
  }
}

// This function runs in a disposable child with synthetic ports. Only the checked
// function declarations are emitted. Never import the original modules here.
async function compare(original, rewritten, inputs, cases, probes, exploreSchedules, simulate) {
  const { isDeepStrictEqual } = require('node:util');
  const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);
  const run = (fn, sample) => simulate(fn, inputs, sample);
  let behavior;
  if (probes) {
    behavior = await exploreSchedules(inputs, probes, async sample => {
      const a = await run(original, sample), b = await run(rewritten, sample);
      return { original: a, rewritten: b, equal: isDeepStrictEqual(a, b) };
    });
    if (behavior.exhausted || behavior.difference) return process.stdout.write(encode({ behavior }));
  }
  let rejectedPromises = 0;
  const exercised = new Set();
  for (const [index, sample] of cases.entries()) {
    const a = await run(original, sample);
    const b = await run(rewritten, sample);
    for (const [index, name] of a.trace) exercised.add(index + '.' + name);
    if (sample.rejectAt > 0 && a.trace.length >= sample.rejectAt) rejectedPromises++;
    if (!isDeepStrictEqual(a,b)) return process.stdout.write(encode({ mismatch: index }));
  }
  process.stdout.write(encode({ runs: cases.length, rejectedPromises, exercised: [...exercised], behavior }));
}

export function verifyProperties(part, core, rewritten, seed = 601, required = [], reference) {
  const inputs = part.inputs;
  const probes = reference ? boundaryInputs(part, reference, edge) : null;
  const generated = fc.sample(fc.tuple(...inputs.map(arbitrary)), { seed, numRuns: 96 });
  const cases = [0, 1, -1, 2147483647, Number.MAX_SAFE_INTEGER].map(n => inputs.map(t => edge(t,n))).concat(generated)
    .flatMap(args => (inputs.some(t => t.ports) ? [0,1,2] : [0]).map(rejectAt => ({ args, rejectAt })));
  const source = ts.createSourceFile(part.path, rewritten, ts.ScriptTarget.Latest, true);
  const wrapper = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === part.symbol);
  const emit = text => ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, removeComments: true },
  }).outputText;
  const isolated = code => '(() => { const exports = {};\n' + code + '\nreturn ' + part.symbol + ';})()';
  const script = [
    '"use strict";',
    'const original = ' + isolated(emit(part.original ?? part.fn.getText(part.sf))) + ';',
    'const rewritten = ' + isolated(emit(core) + emit(wrapper.getText(source))) + ';',
    '(' + compare.toString() + ')(original, rewritten,' + JSON.stringify(inputs) + ',' +
      JSON.stringify(cases) + ',' + JSON.stringify(probes) + ',' + explore.toString() + ',' + simulate.toString() + ');',
  ].join('\n');
  check(Buffer.byteLength(script) <= 4 * 1024 * 1024, 'PROPERTY_INPUT_BUDGET');
  const run = spawnSync(process.execPath, ['--experimental-permission', '--max-old-space-size=96', '--input-type=commonjs', '-'], {
    input: script, encoding: 'utf8', timeout: 6000, maxBuffer: 65536, env: {}, killSignal: 'SIGKILL',
  });
  check(run.status === 0, 'PROPERTY_RUN_FAILED');
  const report = JSON.parse(run.stdout);
  if (reference) {
    check(!report.behavior?.exhausted, 'BEHAVIOR_BUDGET');
    if (report.behavior?.difference) throw Object.assign(new Error('BEHAVIOR_MISMATCH'), {
      code: 'BEHAVIOR_MISMATCH', counterexample: { path: part.path, symbol: part.symbol, ...report.behavior.difference },
    });
  }
  if (Number.isInteger(report.mismatch)) throw Object.assign(new Error('PROPERTY_MISMATCH'), {
    code: 'PROPERTY_MISMATCH', counterexample: { seed, path: part.path, ...cases[report.mismatch] },
  });
  check(report.runs === cases.length && (!inputs.some(t => t.ports) || report.rejectedPromises > 0), 'PORT_NOT_EXERCISED');
  if (reference) {
    const roles = inputs.flatMap((t, i) => Object.keys(t.ports ?? {}).map(name => i + '.' + name));
    check(report.behavior?.rejected > 0 && roles.every(role => report.behavior.covered.includes(role)), 'UNEXERCISED_ROLE');
  }
  check(required.every(role => report.exercised.includes(role)), 'UNEXERCISED_ROLE');
  const { exercised, ...stats } = report;
  return { seed, ...stats, ...(required.length ? { exercised } : {}) };
}
