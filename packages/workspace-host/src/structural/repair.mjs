import ts from 'typescript';
import { spawnSync } from 'node:child_process';
import { check, compile } from './extract.mjs';
import { inspectModule } from './graph.mjs';
import { signature, checkInvariants } from './invariants.mjs';
import { explore } from './behavior.mjs';
import { simulate, edge } from './properties.mjs';

// Abstract whole checked statements over ordered effect calls. No branch,
// exception handler or return shape is supplied by the repair engine.
function effects(part, statement) {
  const slots = [];
  let invalid = false;
  function visit(node) {
    if (ts.isAwaitExpression(node)) {
      const call = node.expression;
      if (!ts.isCallExpression(call) || !call.arguments.every(ts.isIdentifier)) {
        invalid = true;
        return;
      }
      const callee = call.expression;
      const role = ts.isPropertyAccessExpression(callee)
        ? [part.binding(callee.expression), callee.name.text] : [part.binding(callee)];
      const args = call.arguments.map(part.binding);
      if (!role[0] || !args.every(arg => arg?.startsWith('p'))) invalid = true;
      slots.push({ node, role, args });
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(statement);
  if (!invalid && slots.length && slots.length <= 8) return slots;
}

const descriptors = slots => slots.map(({ role, args }) => ({ role, args }));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Replace calls before printing. Refuse to carry any free name, local
// binding, string constant or reference-specific expression into the edit.
function abstractStatement(part, statement, slots) {
  const holes = new Map(slots.map(({ node }, i) => [node, i]));
  let closed = true;
  const result = ts.transform(statement, [context => {
    function visit(node) {
      if (holes.has(node)) return ts.factory.createIdentifier('SLOT_' + holes.get(node));
      if (ts.isIdentifier(node) || ts.isStringLiteral(node)) closed = false;
      return ts.visitEachChild(node, visit, context);
    }
    return visit;
  }]);
  try {
    if (!closed) return;
    const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
    const text = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], part.sf)
      .replace(/}\s+finally/, '} finally').replace(/^(    )+/gm, spaces => ' '.repeat(spaces.length / 2));
    const fragments = text.split(/SLOT_\d+/);
    if (fragments.length === slots.length + 1) return fragments;
  } finally {
    result.dispose();
  }
}

function example(part, port, method) {
  const matches = [];
  for (const statement of part.fn.body.statements) {
    const slots = effects(part, statement);
    if (!slots?.some(slot => same(slot.role, ['p' + port, method]))) continue;
    const fragments = abstractStatement(part, statement, slots);
    if (fragments) matches.push({ slots: descriptors(slots), fragments });
  }
  if (matches.length === 1) return matches[0];
}

export function learnRepairPatterns(groups, invariants) {
  const patterns = [];
  for (const rule of invariants) {
    const { stage, contract, port, trigger, action, kind, denied } = rule;
    const guard = kind === 'requires_true';
    if (guard && denied === undefined) continue;
    const parts = groups.find(group => group[0].name === stage);
    if (!parts || new Set(parts.map(p => p.project)).size < 2 ||
        !parts.every(p => signature(p) === contract)) continue;
    const examples = parts.map(p => example(p, port, guard ? trigger : action));
    if (!examples[0] || !examples.every(e => same(e, examples[0]))) continue;
    patterns.push({ stage, contract, port, trigger, action, kind, ...(guard ? { denied } : {}),
      operation: 'statement', ...examples[0] });
  }
  return patterns;
}

// Align a contiguous region with the reference effect sequence. A local
// introduced only to return an awaited result travels with its declaration.
function regions(part, pattern) {
  const statements = part.fn.body.statements;
  const rows = statements.map(stmt => effects(part, stmt));
  const matches = [];
  for (let i = 0; i < rows.length; i++) {
    const slots = [];
    let j = i;
    while (rows[j] && slots.length < pattern.slots.length) slots.push(...rows[j++]);
    if (!same(descriptors(slots), pattern.slots)) continue;
    const span = statements.slice(i, j);
    if (span.length === 1 && same(abstractStatement(part, span[0], slots), pattern.fragments)) continue;
    // Never erase target-specific branches, computations or fallback values.
    if (!span.every(stmt => ts.isVariableStatement(stmt) ||
        ((ts.isExpressionStatement(stmt) || ts.isReturnStatement(stmt)) &&
          slots.some(s => s.node === stmt.expression)))) continue;
    const variables = span.filter(ts.isVariableStatement);
    if (variables.length) {
      const list = variables[0].declarationList;
      const ret = statements[j];
      if (variables.length !== 1 || !(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 ||
          !ret || !ts.isReturnStatement(ret) || !ret.expression || !ts.isIdentifier(ret.expression) ||
          part.binding(ret.expression) !== part.binding(list.declarations[0].name) ||
          !slots.some(s => s.node === list.declarations[0].initializer)) continue;
      j++;
    }
    matches.push({ start: statements[i].getStart(part.sf), end: statements[j - 1].end, slots });
  }
  return matches;
}

export function proposeRepair(record, audit, module, hash) {
  const [witness] = audit.violations;
  check(audit.status === 'VIOLATION' && witness, 'UNSUPPORTED_VIOLATION');
  const { kind, trigger, action, port } = witness.rule;
  const guard = kind === 'requires_true';
  check(guard ? audit.violations.every(v => v.reason === 'MISSING_SUCCESSFUL_CHECK' &&
    v.rule.kind === kind && v.rule.trigger === trigger && v.rule.port === port) :
    audit.violations.length === 1 && witness.reason === 'MISSING_ATTEMPT' && witness.exit === 'rejected',
    'UNSUPPORTED_VIOLATION');
  const root = module.stages.find(p => p.symbol === audit.symbol);
  check(root, 'UNKNOWN_TARGET');
  const reachable = new Set([root.name]);
  for (const part of [...module.stages].reverse()) {
    if (reachable.has(part.name)) for (const dependency of part.calls) reachable.add(dependency);
  }
  const choices = [];
  const identity = part => hash({ shape: part.shape, kind, trigger, action });
  const eligible = module.stages.filter(part => reachable.has(part.name) && (!guard || part === root));
  for (const part of eligible) {
    const retained = record.repairs?.[identity(part)];
    const patterns = retained ? [retained.recipe] : record.repairPatterns ?? [];
    for (const pattern of patterns) {
      if (pattern.operation !== 'statement' || pattern.kind !== kind ||
          pattern.trigger !== trigger || pattern.action !== action ||
          signature(part) !== pattern.contract || (guard && pattern.port !== port)) continue;
      for (const match of regions(part, pattern)) choices.push({ part, pattern, match });
    }
  }
  check(choices.length === 1, choices.length ? 'AMBIGUOUS_REPAIR' : 'NO_REPAIR_PATTERN');
  const [{ part, pattern, match }] = choices;
  const patternId = identity(part);
  const recipe = record.repairs?.[patternId]?.recipe ?? pattern;
  check(hash(recipe) === hash(pattern), 'INVALID_REPAIR_PATTERN');
  const { start, end, slots } = match;
  const source = part.sf.text;
  const before = source.slice(start, end);
  check(!before.includes('//') && !before.includes('/*'), 'COMMENT_IN_REPAIR');
  const pad = source.slice(source.lastIndexOf('\n', start) + 1, start).match(/^[ \t]*/)[0];
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const fragments = recipe.fragments.map(s => s.replaceAll('\n', newline + pad));
  const after = slots.reduce((text, slot, i) => text + slot.node.getText(part.sf) + fragments[i + 1], fragments[0]);
  const text = source.slice(0, start) + after + source.slice(end);
  return { root, part, recipe, patternId, text, edit: { start, end, before, after },
    witness: guard ? { ...witness, denied: recipe.denied, violations: audit.violations } : witness };
}

// Independent of the invariant miner. Replay the exact counterexample, then
// compare both versions on fresh inputs. Permit same-key cleanup on pending
// failure or termination at a denied check with the consensus return value.
async function differential(original, repaired, inputs, witness, probes, simulate, explore) {
  const { isDeepStrictEqual: equal } = require('node:util');
  const { port, trigger, action } = witness.rule;
  let changed = 0, unchanged = 0, cleanupRejected = 0;
  const violations = witness.violations ?? [witness];
  const guarded = new Set(violations.map(v => v.rule.action));
  async function compare(sample, replay) {
    const a = [], b = [];
    const old = await simulate(original, inputs, sample, a, true);
    const next = await simulate(repaired, inputs, sample, b, true);
    if (replay && !equal(a, replay.events)) throw Error('Witness changed');
    if (!replay && equal(a, b) && equal(old, next)) {
      unchanged++;
    } else if (witness.rule.kind === 'requires_true') {
      const last = b.at(-1);
      if (last?.name !== trigger || last.port !== port || last.outcome !== 'false' ||
          !equal(b, a.slice(0, b.length)) || !equal(next.returned, witness.denied) ||
          a.length <= b.length || !a.slice(b.length).every(e => e.port === port && guarded.has(e.name))) {
        throw Error('Unexpected denial change');
      }
      changed++;
    } else {
      const pending = new Set();
      for (const event of a.filter(e => e.port === port)) {
        if (event.name === trigger && event.outcome === 'true') pending.add(event.args[0]);
        if (event.name === action) pending.delete(event.args[0]);
      }
      const extra = b.at(-1);
      // A rejecting finally block supersedes the first exception. Accept
      // that specific rejection only and report its frequency separately.
      const doubleFailure = extra?.outcome === 'reject';
      const expected = doubleFailure ? ['Error', 'Injected port rejection ' + b.length] : old.rejected;
      if (!('rejected' in old) || !('rejected' in next) || !equal(expected, next.rejected) ||
          pending.size !== 1 || b.length !== a.length + 1 || !equal(a, b.slice(0,-1)) ||
          extra.port !== port || extra.name !== action || !equal(extra.args, [...pending])) {
        throw Error('Unexpected behavior change');
      }
      changed++;
      if (doubleFailure) cleanupRejected++;
    }
    return { original: next, equal: true };
  }
  for (const violation of violations) await compare(violation.sample, violation);
  const replayed = changed;
  const stats = await explore(inputs, probes, compare);
  if (stats.exhausted || changed <= replayed || !unchanged) throw Error('Insufficient coverage');
  process.stdout.write(JSON.stringify({ changed, unchanged, cleanupRejected, witnessReplayed: true }));
}

export function verifyRepair(root, repaired, witness) {
  function emit(part) {
    const js = ts.transpileModule(part.original, { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, removeComments: true,
    } }).outputText;
    return '(()=>{const exports={};\n' + js + '\nreturn ' + part.symbol + ';})()';
  }
  const probes = [0,1,2].map(n => root.inputs.map((type,i) => {
    if (type === 'string') return 'repair-' + i + '-' + n;
    if (type.array) return Array.from({ length:n }, () => edge(type.array, 1));
    return edge(type, 1);
  }));
  const script = '"use strict"; (' + differential.toString() + ')(' + [emit(root), emit(repaired),
    JSON.stringify(root.inputs), JSON.stringify(witness), JSON.stringify(probes),
    simulate.toString(), explore.toString()].join(',') + ');';
  check(Buffer.byteLength(script) <= 4 * 1024 * 1024, 'REPAIR_INPUT_BUDGET');
  const result = spawnSync(process.execPath, ['--experimental-permission','--max-old-space-size=96','--input-type=commonjs','-'],
    { input: script, encoding: 'utf8', env: {}, timeout: 6000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  check(result.status === 0, 'REPAIR_DIFFERENTIAL_FAILED');
  return JSON.parse(result.stdout);
}

// Work on transient snapshots only. Repair outer guards first because
// denial can change reachability of later failures. Re-observe after each
// step and require strict progress without introducing a new violation.
export function planRepair(record, audit, files, original, hash) {
  const { path, symbol } = audit;
  const key = ({ rule, reason }) => JSON.stringify([rule.kind, rule.port, rule.trigger, rule.action, reason]);
  const steps = [], components = [];
  let module = inspectModule(original.program, path, 0);
  const sequenceId = hash({ stages: module.stages.map(p => p.shape),
    entry: module.stages.find(p => p.symbol === symbol)?.name, violations: audit.violations.map(key) });
  const cached = record.repairs?.[sequenceId]?.recipe;
  let report = audit, text = files[path], proposed, first;
  check(audit.status === 'VIOLATION', 'UNSUPPORTED_VIOLATION');
  while (report.status === 'VIOLATION') {
    check(steps.length < 4, 'REPAIR_BUDGET');
    const guard = report.violations.find(v => v.rule.kind === 'requires_true');
    const violations = guard ? report.violations.filter(v => v.rule.kind === guard.rule.kind &&
      v.rule.trigger === guard.rule.trigger && v.rule.port === guard.rule.port) : [report.violations[0]];
    const route = cached ? { repairPatterns: [cached.components[steps.length]] } : record;
    check(!cached || cached.components[steps.length], 'REPAIR_DRIFT');
    const candidate = proposeRepair(route, { ...report, symbol, violations }, module, hash);
    const { root, part, recipe, patternId, witness } = candidate;
    first ??= candidate;
    text = candidate.text;
    proposed = compile({ ...files, [path]: text });
    module = inspectModule(proposed.program, path, 0);
    const entry = module.stages.find(p => p.symbol === symbol);
    const next = checkInvariants(record.invariants, entry);
    const remaining = new Set(report.violations.filter(v => !violations.includes(v)).map(key));
    check(next.status !== 'INCONCLUSIVE' && next.violations.every(v => remaining.has(key(v))) &&
      next.violations.length < report.violations.length, 'REPAIR_INVARIANT_FAILED');
    const differential = verifyRepair(root, entry, witness);
    steps.push({ patternId, symbol: part.symbol, differential });
    components.push(recipe);
    report = next;
  }
  for (const name of new Set(steps.map(step => step.symbol))) {
    if (name === symbol) continue;
    const helper = module.stages.find(p => p.symbol === name);
    check(checkInvariants(record.invariants, helper).status === 'CONSISTENT', 'REPAIR_HELPER_FAILED');
  }
  check(!cached || same(cached.components, components), 'REPAIR_DRIFT');
  if (steps.length === 1) return { ...steps[0], recipe: first.recipe, edit: first.edit, text, proposed };
  const recipe = { operation: 'sequence', components };
  const patternId = sequenceId;
  const differential = { changed: 0, unchanged: 0, cleanupRejected: 0, witnessReplayed: true };
  for (const step of steps) {
    for (const field of ['changed', 'unchanged', 'cleanupRejected']) differential[field] += step.differential[field];
  }
  // A single atomic edit against the original snapshot. Intermediate offsets
  // belong to different snapshots and cannot safely be applied in sequence.
  const edit = { start: 0, end: files[path].length, before: files[path], after: text };
  return { symbol, patternId, recipe, edit, text, proposed, steps, differential };
}
