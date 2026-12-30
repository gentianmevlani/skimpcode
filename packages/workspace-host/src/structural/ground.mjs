import ts from 'typescript';
import { check } from './extract.mjs';
import { catalog } from './synthesize.mjs';

// Operation vocabulary comes from the signed project set. Never use fuzzy
// similarity or global synonym expansion to select an effect.
const filler = new Set(('a an the and with for from to of each in using please build create implement workflow ' +
  'function that can should my our this').split(' '));
const veto = /\b(no|not|none|never|without|skip|omit|except|unless|avoid|disable|bypass|only|instead|or|before|after|if|when|while|until|parallel|concurrent|twice|once)\b/i;
const words = value => value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+/g) ?? [];

// Original wrapper parameter names preserve domain nouns lost in alpha renaming.
// Only names attested at every corresponding site count as shared vocabulary.
function parameterNames(record) {
  let common;
  for (const site of record.sites) {
    const file = ts.createSourceFile(site.path, site.rewritten, ts.ScriptTarget.Latest, true);
    const names = new Map();
    for (const fn of file.statements.filter(ts.isFunctionDeclaration)) {
      const call = fn.body?.statements[0]?.expression;
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue;
      fn.parameters.forEach((p, i) => {
        const key = call.expression.text + ':' + i;
        if (!common || common.get(key) === p.name.text) names.set(key, p.name.text);
      });
    }
    common = names;
  }
  return common ?? new Map();
}

function describe(stage, names) {
  const effects = [], nouns = new Set();
  const add = text => words(text).forEach(w => nouns.add(w));
  add(names.get(stage.id + ':' + stage.position) ?? '');
  for (const input of stage.inputs) {
    for (const [i, key] of (input.methods ?? []).entries()) {
      const [name] = JSON.parse(key);
      const declaration = input.declarations[i];
      effects.push({ name, declaration });
      const params = declaration.slice(declaration.indexOf('(') + 1, declaration.indexOf(')'));
      for (const [, param] of params.matchAll(/([a-zA-Z]+)\s*:/g)) add(param);
    }
  }
  for (const [, prop] of stage.output.matchAll(/([a-zA-Z]+)\s*:/g)) add(prop);
  return { ...stage, effects, nouns };
}

// Infer a public interface from a unique, type-connected cover of requested
// operations. The existing compiler and independent target suite still run.
export function groundIntent(record, intent) {
  check(typeof intent === 'string' && intent.trim() && intent.length <= 512 &&
    /^[A-Za-z0-9 ,\n\t]+\.?$/.test(intent.trim()) && !veto.test(intent), 'UNSUPPORTED_INTENT');
  let quantity;
  const text = intent.replace(/\b([a-z]+)\s+for\s+(0|[1-9]\d*)\s*(ms|milliseconds?)\b/i, (_, op, n) => {
    quantity = { operation: op.toLowerCase(), value: Number(n), unit: 'ms' };
    return op;
  });
  check(!/\d/.test(text) && (!quantity || Number.isSafeInteger(quantity.value)), 'INVALID_QUANTITY');
  const tokens = words(text);
  const names = parameterNames(record);
  const index = catalog(record.core, record.graph);
  const stages = [...index.values()].flat()
    .filter(s => s.inputs.filter(p => !p.methods && !p.hole).length === 1)
    .map(s => describe(s, names));
  const operations = new Set(stages.flatMap(s => s.effects.map(e => e.name.toLowerCase())));
  const translations = [];
  const aliases = new Map();
  for (const role of record.vocabulary ?? []) {
    const word = role.local.toLowerCase();
    if (filler.has(word) || word === 'then' || !/^[a-z]+$/.test(word)) continue;
    if (!aliases.has(word)) aliases.set(word, []);
    aliases.get(word).push(role);
  }
  const groups = [[]], requested = new Set(), qualifiers = [];
  for (const token of tokens) {
    if (token === 'then') {
      check(groups.at(-1).length, 'UNSUPPORTED_INTENT');
      groups.push([]);
    } else if (operations.has(token) || aliases.has(token)) {
      let operation = token;
      if (aliases.has(token)) {
        const candidates = aliases.get(token);
        const [role] = candidates;
        check(!operations.has(token) && candidates.every(r => r.stage === role.stage &&
          r.operation === role.operation && r.index === role.index), 'AMBIGUOUS_VOCABULARY');
        operation = role.operation.toLowerCase();
        translations.push({ term: token, operation, stage: role.stage });
        if (quantity?.operation === token) quantity.operation = operation;
      }
      check(!requested.has(operation), 'REPEATED_OPERATION');
      requested.add(operation);
      groups.at(-1).push(operation);
    } else if (!filler.has(token)) qualifiers.push(token);
  }
  check(requested.size && groups.at(-1).length, 'INSUFFICIENT_INTENT');
  const available = new Map();
  for (const stage of stages) {
    if (!stage.effects.length || !stage.effects.every(e => requested.has(e.name.toLowerCase()))) continue;
    const type = stage.inputs[stage.position].type;
    if (!available.has(type)) available.set(type, []);
    available.get(type).push(stage);
  }
  let expanded = 0;
  const matches = [];
  function visit(path, seen, options) {
    for (const stage of options) {
      if (matches.length > 1) return;
      check(++expanded <= 2048, 'SEARCH_EXHAUSTED');
      const next = new Map(seen);
      for (const { name } of stage.effects) next.set(name.toLowerCase(), path.length);
      if (next.size !== seen.size + stage.effects.length) continue;
      const route = [...path, stage];
      if (next.size < requested.size) {
        visit(route, next, available.get(stage.output) ?? []);
        continue;
      }
      if (route.length < 2) continue;
      if (translations.some(t => route[next.get(t.operation)]?.id !== t.stage)) continue;
      const nouns = new Set(route.flatMap(s => [...s.nouns]));
      if (!qualifiers.every(q => nouns.has(q) || (q.endsWith('s') && nouns.has(q.slice(0,-1))))) continue;
      const positions = groups.map(group => group.map(op => next.get(op)));
      if (positions.some((pos, i) => i && Math.min(...pos) <= Math.max(...positions[i-1]))) continue;
      matches.push(route);
    }
  }
  for (const options of available.values()) visit([], new Map(), options);
  check(matches.length === 1, matches.length ? 'AMBIGUOUS_INTENT' : 'UNGROUNDED_INTENT');
  const [route] = matches;
  let binding;
  const holes = [];
  for (const stage of route) {
    for (const [position, input] of stage.inputs.entries()) {
      if (!input.hole) continue;
      if (quantity && input.quantity?.operation.toLowerCase() === quantity.operation &&
          input.quantity.unit === quantity.unit) {
        check(!binding, 'AMBIGUOUS_QUANTITY');
        binding = { stage: stage.id, position, ...input.quantity, value: quantity.value };
      } else holes.push(input);
    }
  }
  check(!quantity || binding, 'UNGROUNDED_QUANTITY');
  const effects = route.flatMap(s => s.effects);
  const params = ['input: ' + route[0].inputs[route[0].position].type,
    ...holes.map((p,i) => 'option' + i + ': ' + p.type),
    'port: { ' + effects.map(e => e.declaration).join(' ') + ' }'];
  const declaration = 'export declare function workflow(' + params.join(', ') + '): Promise<' + route.at(-1).output + '>;';
  return { declaration, operations: effects.map(e => e.name), stages: route.map(s => s.id), expanded, translations, ...(binding ? { binding } : {}) };
}
