import ts from 'typescript';
import { alignStages, adaptArgument } from './roles.mjs';
import { posix } from 'node:path';
import { check, inspect, tokens } from './extract.mjs';

// Discover the dependency DAG by symbol identity before matching across projects.
// Typed call edges replace enumeration of arbitrary permutations.
export function inspectModule(program, path, project) {
  const sf = program.getSourceFile('/project/' + path);
  check(sf.statements.length > 0 && sf.statements.length <= 32 &&
    sf.statements.every(ts.isFunctionDeclaration), 'UNSUPPORTED_PROTOCOL_MODULE');
  const checker = program.getTypeChecker();
  const declarations = new Map(sf.statements.map(fn => [checker.getSymbolAtLocation(fn.name), fn]));
  const stages = [];
  const names = new Map(), active = new Set();
  function visit(fn) {
    const id = checker.getSymbolAtLocation(fn.name);
    if (names.has(id)) return;
    check(!active.has(id), 'RECURSIVE_DEPENDENCY');
    active.add(id);
    function walk(n) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const local = declarations.get(checker.getSymbolAtLocation(n.expression));
        if (local) visit(local);
      }
      ts.forEachChild(n, walk);
    }
    walk(fn.body);
    active.delete(id);
    const name = 'stage' + stages.length;
    const part = inspect(program, path, fn.name.text, new Map(names));
    stages.push({ ...part, original: sf.text, name, project });
    names.set(id, name);
  }
  sf.statements.forEach(visit);
  return { path, project, stages };
}

export function extractGraph(modules, { behavioral = false } = {}) {
  check(modules.length >= 2, 'DISTINCT_FILES_REQUIRED');
  const count = modules[0].stages.length;
  check(modules.every(m => m.stages.length === count), 'INCOMPATIBLE_STRUCTURE');
  const aligned = alignStages(modules, behavioral);
  const comparisons = [], groups = [];
  const vocabulary = [];
  const graph = [], declarations = [], extra = new Map();
  const values = modules.map(() => new Map());
  const wrappers = modules.map(() => []);
  const allHoles = new Map();
  const portTypes = new Map();
  function paramType(base, i) {
    const type = base.types[i];
    if (!base.inputs[i].ports) return type;
    if (!portTypes.has(type)) portTypes.set(type, 'Port' + portTypes.size);
    return portTypes.get(type);
  }
  for (let index = 0; index < count; index++) {
    const parts = aligned.map(m => m[index].part);
    const [base] = parts;
    groups.push(parts);
    const entries = aligned.map(m => m[index]);
    for (const { part, literals, candidatesTested = 1 } of entries) {
      if (literals) comparisons.push({ part, base, candidatesTested });
    }
    const replacements = new Map();
    const args = new Set(base.calls.flatMap(dep => extra.get(dep)));
    for (const [i, literal] of base.literals.entries()) {
      const local = entries.map(e => e.literals ? e.literals.get(literal) : e.part.literals[i]);
      if (!local.some(n => n && n.text !== literal.text)) continue;
      check(local.every(Boolean), 'UNALIGNED_POLICY_PARAMETER');
      const name = 'h' + allHoles.size;
      allHoles.set(name, ts.isStringLiteral(literal) ? 'string' : 'number');
      replacements.set(literal, name);
      args.add(name);
      parts.forEach((part, j) => values[j].set(name, local[j].getText(part.sf)));
    }
    extra.set(base.name, [...args]);
    const params = base.types.map((_, i) => 'p' + i + ': ' + paramType(base, i));
    for (const arg of args) params.push(arg + ': ' + allHoles.get(arg));
    const signature = 'export ' + (base.async ? 'async ' : '') + 'function ' + base.name + '(' + params.join(', ') + '): ' + base.result;
    const generation = 1 + Math.max(0, ...base.calls.map(id => graph.find(s => s.id === id).generation));
    graph.push({ id: base.name, signature, generation, dependencies: base.calls });
    declarations.push(signature + ' ' + base.body(replacements, extra));
    parts.forEach((p, j) => {
      const { bindings } = aligned[j][index];
      for (const role of bindings) {
        if (role.local !== role.operation && modules[j].project !== modules[0].project) {
          vocabulary.push({ ...role, stage: base.name, project: modules[j].project, path: p.path, symbol: p.symbol });
        }
      }
      const actual = [...p.fn.parameters.map((arg, i) => adaptArgument(arg, i, bindings)), ...[...args].map(name => values[j].get(name))];
      const params = p.fn.parameters.map((arg,i) => arg.name.text + ': ' + paramType(p,i));
      const head = 'export ' + (p.async ? 'async ' : '') + 'function ' + p.symbol + '(' + params.join(', ') + '): ' + p.result + ' ';
      wrappers[j].push(head + '{ return ' + base.name + '(' + actual.join(', ') + '); }');
    });
  }
  for (const [type, name] of portTypes) declarations.unshift('export type ' + name + ' = ' + type + ';');
  const core = declarations.join('\n') + '\n';
  const sites = modules.map((m, i) => {
    const path = posix.relative(posix.dirname(m.path), 'islx-protocol');
    const imp = "import { " + [...graph.map(s => s.id), ...portTypes.values()].join(', ') + " } from '" + (path.startsWith('../') ? path : './' + path) + "';";
    const text = [imp, ...wrappers[i]].join('\n') + '\n';
    const saved = tokens(m.stages[0].sf.text) - tokens(text);
    check(saved > 0, 'NO_COMPRESSION');
    return { path: m.path, project: m.project, saved, text, symbol: m.stages.map(s => s.symbol).join(', ') };
  });
  const savedTokens = sites.reduce((sum, s) => sum + s.saved, 0) - tokens(core);
  check(savedTokens > 0, 'NO_COMPRESSION');
  return { graph, vocabulary, comparisons, groups, core, signature: graph.map(s => s.signature).join('\n'), wrappers: sites, savedTokens, holes: allHoles.size };
}
