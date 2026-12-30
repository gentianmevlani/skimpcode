import ts from 'typescript';
import { check } from './extract.mjs';
import { verifyProperties } from './properties.mjs';

const printer = ts.createPrinter({ removeComments: true });
const render = (node, part) => printer.printNode(ts.EmitHint.Unspecified, node, part.sf);

// Only independently callable stages participate. Retain argument names in
// method signatures so equally typed quantities such as ms and seconds differ.
function describe(part) {
  const replacements = new Map();
  // Do not generalize policy guards, error tags or string constants to
  // justify a rename. Only direct numeric port arguments may vary.
  const invocations = new Set(part.portCalls.map(c => c.member.parent.parent));
  part.literals.forEach((literal, i) => {
    if (ts.isNumericLiteral(literal) && invocations.has(literal.parent)) {
      replacements.set(literal, 'hole' + i);
    }
  });
  const methods = [];
  const types = part.types.map((type, index) => {
    if (!part.inputs[index].ports) return type;
    const param = part.fn.parameters[index];
    const roles = param.type.members.map(m => {
      const signature = JSON.stringify([m.parameters.map(p => render(p, part)), render(m.type, part)]);
      const type = JSON.stringify([m.parameters.map(p => render(p.type, part)), render(m.type, part)]);
      return { index, method: m.name.text, signature, type, calls: [] };
    });
    const byName = new Map(roles.map(role => [role.method, role]));
    let ordinal = 0;
    for (const { receiver, member } of part.portCalls) {
      if (receiver !== 'p' + index) continue;
      const role = byName.get(member.text);
      role.calls.push(ordinal++);
      replacements.set(member, 'operation' + role.calls[0]);
    }
    roles.sort((a, b) => a.calls[0] - b.calls[0]);
    methods.push(...roles);
    return roles.map(r => [r.signature, r.calls]);
  });
  return { part, methods, key: JSON.stringify([part.async, types, part.result, part.body(replacements)]) };
}

function match(left, right) {
  if (left.part.shape === right.part.shape) return [];
  if (left.key !== right.key || !left.methods.length) return null;
  const bindings = [];
  for (const [i, a] of left.methods.entries()) {
    const b = right.methods[i];
    if (!a.calls.length || !b.calls.length) return null;
    if (a.method !== b.method) {
      // A shared spelling cannot silently move to a different role. Never
      // guess between indistinguishable same-signature effects by position.
      if ([left, right].some(side => side.methods.filter(m =>
        m.index === a.index && m.type === a.type).length !== 1)) return null;
      if (right.methods.some(m => m.method === a.method) || left.methods.some(m => m.method === b.method)) return null;
    }
    bindings.push({ index: a.index, operation: a.method, local: b.method });
  }
  return bindings;
}

// Type agreement only proposes a comparison. Never align unrelated literals
// by their position in two different programs.
function behavioralCandidate(left, right) {
  const a = left.part, b = right.part;
  if (!left.methods.length || left.methods.length !== right.methods.length ||
      a.async !== b.async || a.result !== b.result || a.types.length !== b.types.length ||
      a.types.some((t, i) => a.inputs[i].ports ? !b.inputs[i].ports : t !== b.types[i])) return null;
  const bindings = [];
  const literals = new Map();
  for (const role of left.methods) {
    const same = m => m.index === role.index && m.type === role.type;
    const candidates = right.methods.filter(same);
    if (left.methods.filter(same).length !== 1 || candidates.length !== 1) return null;
    const [other] = candidates;
    if (!role.calls.length || !other.calls.length || role.signature !== other.signature) return null;
    if (role.method !== other.method && (right.methods.some(m => m.method === role.method) ||
        left.methods.some(m => m.method === other.method))) return null;
    bindings.push({ index: role.index, operation: role.method, local: other.method });
    // A single numeric port argument (e.g. delay in ms) may differ at a site.
    const argument = (part, method) => {
      const calls = part.portCalls.filter(c => c.receiver === 'p' + method.index && c.member.text === method.method);
      if (calls.length !== 1) return;
      const args = calls[0].member.parent.parent.arguments;
      if (args.length === 1 && ts.isNumericLiteral(args[0])) return args[0];
    };
    const from = argument(a, role), to = argument(b, other);
    if (from && to) literals.set(from, to);
  }
  return { part: b, bindings, literals };
}

// Search probes use a separate seed. Confirm the winning pair again using
// the final emitted wrapper, unchanged project suites and admission seed.
function distinguish(base, choice) {
  const { part, bindings, literals } = choice;
  let target = 'referenceImpl';
  while (part.symbol === target || part.fn.parameters.some(p => p.name.text === target)) target += '_';
  const args = part.fn.parameters.map((p, i) => adaptArgument(p, i, bindings));
  const params = base.fn.parameters.map((_, i) => 'p' + i);
  const replacements = new Map();
  for (const [from, to] of literals) {
    const name = 'h' + replacements.size;
    replacements.set(from, name);
    params.push(name);
    args.push(to.getText(part.sf));
  }
  const core = 'async function ' + target + '(' + params.join(', ') + ') ' + base.body(replacements);
  const wrapper = 'async function ' + part.symbol + '(' + part.fn.parameters.map(p => p.name.text).join(', ') +
    ') { return ' + target + '(' + args.join(', ') + '); }';
  try {
    verifyProperties(part, core, wrapper, 719, [], base);
    return true;
  } catch (error) {
    if (error.code === 'BEHAVIOR_MISMATCH' || error.code === 'PROPERTY_MISMATCH') return false;
    throw error;
  }
}

export function alignStages(modules, behavioral = false) {
  const [first] = modules;
  const original = modules.map(m => m.stages.map(part => ({ part, bindings: [] })));
  const duplicateShapes = new Set(first.stages.map(p => p.shape)).size !== first.stages.length;
  const sameOrder = modules.every(m => m.stages.every((p, i) => p.shape === first.stages[i].shape));
  if (sameOrder && !(behavioral && duplicateShapes && first.stages.every(p => !p.calls.length))) return original;
  check(modules.every(m => m.stages.every(p => !p.calls.length)), 'INCOMPATIBLE_STRUCTURE');
  const reference = first.stages.map(describe);
  let searchBudget = 32;
  return modules.map((module, projectIndex) => {
    if (!projectIndex) return original[0];
    const candidates = module.stages.map(describe);
    const used = new Set();
    return reference.map(base => {
      let choices = candidates.map(candidate => ({
        part: candidate.part, bindings: match(base, candidate),
      })).filter(c => c.bindings !== null);
      if (behavioral && choices.length !== 1) {
        const tied = choices.length > 1;
        choices = [];
        for (const candidate of candidates) {
          const proposed = behavioralCandidate(base, candidate);
          if (proposed) choices.push(proposed);
        }
        if (tied) check(choices.length > 1, 'AMBIGUOUS_STAGE_ROLE');
        if (choices.length > 1) {
          const count = choices.length;
          searchBudget -= count;
          check(searchBudget >= 0, 'BEHAVIOR_SEARCH_BUDGET');
          choices = choices.filter(choice => distinguish(base.part, choice));
          check(choices.length, 'NO_BEHAVIORAL_MATCH');
          if (choices.length === 1) choices[0].candidatesTested = count;
        }
      }
      check(choices.length, 'INCOMPATIBLE_STRUCTURE');
      check(choices.length === 1 && !used.has(choices[0].part), 'AMBIGUOUS_STAGE_ROLE');
      used.add(choices[0].part);
      return choices[0];
    });
  });
}

export function adaptArgument(arg, index, bindings) {
  const roles = bindings.filter(r => r.index === index);
  if (!roles.some(r => r.local !== r.operation)) return arg.name.text;
  // Preserve the original receiver even for class-backed port methods.
  const rest = arg.name.text === 'xs' ? 'args' : 'xs';
  const forwards = roles.map(r => r.operation + ': (...' + rest + ') => ' + arg.name.text + '.' + r.local + '(...' + rest + ')');
  return '{ ' + forwards.join(', ') + ' }';
}
