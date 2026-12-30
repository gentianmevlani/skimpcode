import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { explore } from './behavior.mjs';
import { check } from './extract.mjs';
import { edge, simulate } from './properties.mjs';

// Only compare the same public interface. An operation name alone cannot
// establish that a rule transfers to another project.
export function signature(part) {
  return createHash('sha256').update(JSON.stringify([part.async, part.types, part.result])).digest('hex');
}

function candidates(part) {
  const rules = [];
  for (const [port, input] of part.inputs.entries()) {
    if (!input.ports) continue;
    const methods = part.fn.parameters[port].type.members;
    if (methods.length > 64) return [];
    for (const gate of methods) {
      const trigger = gate.name.text;
      if (input.ports[trigger] !== 'boolean') continue;
      for (const method of methods) {
        const action = method.name.text;
        if (trigger === action) continue;
        if (rules.length >= 64) return [];
        rules.push({ kind: 'requires_true', port, trigger, action });
        if (input.ports[action] === 'void' && gate.parameters.length === 1 && method.parameters.length === 1 &&
            [ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword].includes(gate.parameters[0].type.kind) &&
            gate.parameters[0].type.kind === method.parameters[0].type.kind) {
          rules.push({ kind: 'paired_attempt', port, trigger, action });
        }
      }
    }
  }
  return rules;
}

// Runs entirely in the child. Each hypothesis is falsified by one violating
// trace. Require affirmative, negative and exceptional evidence to retain it.
async function measure(fn, inputs, probes, rules, explore, simulate) {
  const reports = rules.map(() => ({ positive: 0, denied: 0, rejected: 0, action: 0, failureBetween: 0 }));
  const denials = rules.map(() => new Set());
  const keys = rules.map(() => new Set());
  const result = await explore(inputs, probes, async sample => {
    const events = [];
    const original = await simulate(fn, inputs, sample, events);
    for (const [i, rule] of rules.entries()) {
      const report = reports[i];
      if (report.violation) continue;
      const pending = new Map();
      let granted = false, reason;
      for (const e of events) {
        if (e.port === rule.port && e.name === rule.trigger) {
          granted = e.outcome === 'true';
          if (granted) {
            report.positive++;
            if (rule.kind === 'paired_attempt') {
              const key = e.args[0];
              if (pending.has(key)) { reason = 'REPEATED_ACQUISITION'; break; }
              keys[i].add(key);
              pending.set(key, false);
            }
          } else if (e.outcome === 'false') {
            report.denied++;
            const value = original.returned;
            const scalar = typeof value === 'boolean' || (Number.isSafeInteger(value) && !Object.is(value, -0));
            denials[i].add(e === events.at(-1) && scalar ? value : null);
          }
          else report.rejected++;
        } else if (e.port === rule.port && e.name === rule.action) {
          report.action++;
          if (rule.kind === 'paired_attempt') {
            const interrupted = pending.get(e.args[0]);
            if (!pending.delete(e.args[0])) { reason = 'UNMATCHED_ATTEMPT'; break; }
            if (interrupted) report.failureBetween++;
          } else if (!granted) { reason = 'MISSING_SUCCESSFUL_CHECK'; break; }
        } else if (e.outcome === 'reject') {
          for (const key of pending.keys()) pending.set(key, true);
        }
      }
      if (!reason && pending.size) reason = 'MISSING_ATTEMPT';
      if (reason) report.violation = { reason, sample, events, exit: 'rejected' in original ? 'rejected' : 'returned' };
    }
    return { original, equal: true };
  });
  for (const [i, report] of reports.entries()) {
    report.distinctKeys = keys[i].size;
    report.supported = Boolean(!report.violation && report.positive && report.denied && report.rejected && report.action &&
      (rules[i].kind !== 'paired_attempt' || (report.distinctKeys >= 2 && report.failureBetween)));
  }
  process.stdout.write(JSON.stringify({ runs: result.runs, exhausted: result.exhausted, reports,
    denials: denials.map(values => values.size === 1 ? [...values][0] : null) }));
}

function observe(part, rules, salt) {
  const probes = [1, 2, 3].map(n => part.inputs.map((type, i) => {
    if (type === 'string') return 'sample-' + salt + '-' + i + '-' + n;
    if (type === 'number') return salt * 100 + i + n;
    if (type.array) return n === 3 ? [] : [edge(type.array, n)];
    return edge(type, n);
  }));
  const code = ts.transpileModule(part.original, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, removeComments: true },
  }).outputText;
  const script = '"use strict"; const fn = (()=>{const exports={};\n' + code + '\nreturn ' + part.symbol +
    ';})();\n(' + measure.toString() + ')(fn,' + JSON.stringify(part.inputs) + ',' + JSON.stringify(probes) +
    ',' + JSON.stringify(rules) + ',' + explore.toString() + ',' + simulate.toString() + ');';
  check(Buffer.byteLength(script) <= 4 * 1024 * 1024, 'INVARIANT_INPUT_BUDGET');
  const proc = spawnSync(process.execPath, ['--experimental-permission', '--max-old-space-size=96', '--input-type=commonjs', '-'],
    { input: script, encoding: 'utf8', env: {}, timeout: 6000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  check(proc.status === 0, 'INVARIANT_RUN_FAILED');
  const result = JSON.parse(proc.stdout);
  check(!result.exhausted && result.runs > 0 && result.reports.length === rules.length, 'INVARIANT_BUDGET');
  return result;
}

export function discoverInvariants(groups) {
  const learned = [];
  for (const parts of groups) {
    const [base] = parts;
    if (new Set(parts.map(p => p.project)).size < 2) continue;
    const contract = signature(base);
    if (!parts.every(part => signature(part) === contract)) continue;
    const rules = candidates(base);
    if (!rules.length || rules.length > 64) continue;
    const results = parts.map(part => observe(part, rules, part.project + 1));
    rules.forEach((rule, i) => {
      if (!results.every(result => result.reports[i].supported)) return;
      const denied = results[0].denials[i];
      const policy = rule.kind === 'requires_true' && denied !== null && results.every(r => r.denials[i] === denied)
        ? { denied } : {};
      learned.push({ ...rule, ...policy, stage: base.name, contract, support: results.map((result, j) => ({
        project: parts[j].project, runs: result.runs, ...result.reports[i],
      })) });
    });
  }
  return learned;
}

export function checkInvariants(invariants, part) {
  const contract = signature(part);
  const matching = invariants.filter(rule => rule.contract === contract);
  check(matching.length, 'NO_MATCHING_INVARIANTS');
  check(new Set(matching.map(rule => rule.stage)).size === 1, 'AMBIGUOUS_INVARIANTS');
  const rules = matching.map(({ kind, port, trigger, action }) => ({ kind, port, trigger, action }));
  const { runs, reports } = observe(part, rules, 10001);
  const violations = reports.flatMap((report, i) => report.violation ? [{ rule: rules[i], ...report.violation }] : []);
  const status = violations.length ? 'VIOLATION' : reports.every(r => r.supported) ? 'CONSISTENT' : 'INCONCLUSIVE';
  return { status, stage: matching[0].stage, runs, checked: rules.length, violations };
}
