import ts from 'typescript';
import { check, compile, inspect } from './extract.mjs';

const print = ts.createPrinter({ removeComments: true });
const render = (node, file) => print.printNode(ts.EmitHint.Unspecified, node, file);

// Compare method signatures independently of parameter names. TypeScript
// permits bivariant method parameters, which is too permissive for routing.
function methodKeys(type, file) {
  return type.members.map(m => {
    check(m.parameters.every(p => ts.isIdentifier(p.name) && p.name.text !== 'this' &&
      !p.dotDotDotToken && !p.questionToken && !p.initializer), 'UNSUPPORTED_PORT');
    return JSON.stringify([m.name.text, m.parameters.map(p => render(p.type, file)), render(m.type, file)]);
  });
}

// A target is an existing public declaration. Never splice a supplied body
// into the candidate or use a test result to choose among ambiguous plans.
function targetOf(declaration) {
  check(typeof declaration === 'string' && declaration.length <= 16384, 'INVALID_TARGET');
  const file = ts.createSourceFile('workflow.ts', declaration, ts.ScriptTarget.Latest, true);
  const [fn] = file.statements;
  check(!file.parseDiagnostics.length && file.statements.length === 1 &&
    ts.isFunctionDeclaration(fn) && fn.name && !fn.body && !fn.typeParameters && !fn.asteriskToken &&
    fn.modifiers?.map(m => m.kind).join() === [ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DeclareKeyword].join() &&
    fn.type && fn.parameters.every(p => ts.isIdentifier(p.name) && !p.modifiers), 'INVALID_TARGET');
  const header = 'export async function ' + fn.name.text + '(' +
    fn.parameters.map(p => render(p, file)).join(', ') + '): ' + render(fn.type, file);
  const stub = header + ' { throw "unimplemented"; }';
  const { program } = compile({ 'workflow.ts': stub });
  const part = inspect(program, 'workflow.ts', fn.name.text);
  const data = [], methods = new Set();
  let port;
  part.inputs.forEach((input, i) => {
    const name = part.fn.parameters[i].name.text;
    if (!input.ports) data.push({ type: part.types[i], name });
    else {
      check(!port, 'MULTIPLE_TARGET_PORTS');
      port = name;
      for (const method of methodKeys(part.fn.parameters[i].type, part.sf)) methods.add(method);
    }
  });
  check(port && data.length, 'INVALID_TARGET');
  return { header, stub, port, methods, data, output: render(part.fn.type.typeArguments[0], part.sf) };
}

export function catalog(core, graph) {
  const file = ts.createSourceFile('islx-protocol.ts', core, ts.ScriptTarget.Latest, true);
  const aliases = new Map(file.statements.filter(ts.isTypeAliasDeclaration).map(d => [d.name.text, d.type]));
  const index = new Map();
  // An internal helper may rely on a check in its caller. Only standalone
  // exports with no incoming or outgoing edges may be recombined.
  const internal = new Set(graph.flatMap(stage => stage.dependencies));
  for (const fn of file.statements.filter(ts.isFunctionDeclaration)) {
    const id = fn.name.text;
    if (internal.has(id) || !graph.some(stage => stage.id === id && !stage.dependencies.length)) continue;
    const inputs = fn.parameters.map(p => {
      const type = render(p.type, file);
      const port = aliases.get(type);
      return { type, methods: port && methodKeys(port, file), hole: p.name.text.startsWith('h'),
        declarations: port?.members.map(m => render(m, file)) };
    });
    const result = ts.isTypeReferenceNode(fn.type) ? fn.type.typeArguments[0] : fn.type;
    const output = render(result, file);
    // Use independent stages only. A nested call carries its own control flow
    // and cannot be safely split into a linear chain.
    let nested = false;
    const called = new Set();
    // Literal holes are unique in extracted standalone stages. A quantity
    // may specialize one only when it flows directly to a named numeric port.
    const uses = new Map();
    const numericArgs = new Map();
    function visit(node) {
      if (ts.isIdentifier(node)) uses.set(node.text, (uses.get(node.text) ?? 0) + 1);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) nested = true;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const receiver = node.expression.expression.getText(file);
        const operation = node.expression.name.text;
        called.add(receiver + '.' + operation);
        const param = fn.parameters.find(p => p.name.text === receiver);
        const method = param && aliases.get(render(param.type, file))?.members.find(m => m.name.text === operation);
        if (method?.parameters.length === 1 && method.parameters[0].type.kind === ts.SyntaxKind.NumberKeyword &&
            node.arguments.length === 1 && ts.isIdentifier(node.arguments[0])) {
          numericArgs.set(node.arguments[0].text, { operation, unit: method.parameters[0].name.text });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(fn.body);
    if (nested || fn.parameters.some(p => aliases.get(render(p.type, file))?.members.some(
      m => !called.has(p.name.text + '.' + m.name.text)))) continue;
    inputs.forEach((input, position) => {
      const name = fn.parameters[position].name.text;
      if (input.hole && input.type === 'number' && uses.get(name) === 1) input.quantity = numericArgs.get(name);
      if (input.methods || input.hole) return;
      if (!index.has(input.type)) index.set(input.type, []);
      index.get(input.type).push({ id, inputs, position, output });
    });
  }
  return index;
}

// Each step consumes the previous result plus uniquely typed target inputs.
// Search only the bucket for that result. Exhaustion always abstains.
export function synthesize({ core, graph }, declaration, binding) {
  const goal = targetOf(declaration);
  if (binding) check(Number.isSafeInteger(binding.value) && binding.value >= 0, 'INVALID_QUANTITY');
  const index = catalog(core, graph);
  const reserved = new Set([...goal.data.map(d => d.name), goal.port]);
  const solutions = new Map();
  let expanded = 0;
  function search(value, remaining, effects, path, lines) {
    if (solutions.size > 1) return;
    if (path.length >= 2 && value.type === goal.output && !remaining.length && effects.size === goal.methods.size) {
      const source = "import * as protocol from './islx-protocol';\n" + goal.header +
        ' {\n' + lines.join('\n') + '\n  return ' + value.name + ';\n}\n';
      solutions.set(source, { source, stages: path });
      return;
    }
    for (const stage of index.get(value.type) ?? []) {
      if (path.includes(stage.id)) continue;
      check(++expanded <= 2048, 'SEARCH_EXHAUSTED');
      const next = [...remaining], used = new Set(effects), args = [];
      let valid = true;
      for (const [i, input] of stage.inputs.entries()) {
        if (i === stage.position) args.push(value.name);
        else if (input.methods) {
          if (input.methods.some(m => !goal.methods.has(m))) { valid = false; break; }
          input.methods.forEach(m => used.add(m));
          args.push(goal.port);
        } else if (binding && stage.id === binding.stage && i === binding.position &&
          input.quantity?.operation === binding.operation && input.quantity.unit === binding.unit) {
          args.push(String(binding.value));
        } else {
          const matches = next.filter(d => d.type === input.type);
          if (matches.length !== 1) { valid = false; break; }
          args.push(matches[0].name);
          next.splice(next.indexOf(matches[0]), 1);
        }
      }
      if (!valid) continue;
      const name = 'step' + path.length;
      check(!reserved.has(name) && !reserved.has('protocol'), 'NAME_CONFLICT');
      const line = '  const ' + name + ' = await protocol.' + stage.id + '(' + args.join(', ') + ');';
      search({ name, type: stage.output }, next, used, [...path, stage.id], [...lines, line]);
    }
  }
  for (const input of goal.data) search(input, goal.data.filter(d => d !== input), new Set(), [], []);
  check(solutions.size === 1, solutions.size ? 'AMBIGUOUS_PLAN' : 'NO_PLAN');
  const [solution] = solutions.values();
  const files = { 'islx-protocol.ts': core, 'workflow.ts': solution.source };
  // Full strict compilation checks port method signatures and actual calls.
  const { emitted } = compile(files);
  return { ...solution, expanded, files, emitted, stub: goal.stub };
}
