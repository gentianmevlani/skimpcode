import { spawnSync } from 'node:child_process';
import { sha256Hex as hash } from './internal/crypto-canon.mjs';
import ts from './internal/typescript-loader.mjs';

function check(ok, code) {
  if (!ok) throw Object.assign(Error(code), { code });
}

// The emitted function is standalone. Only an identifier and a literal
// ruleset enter the closed syntax tree, through TypeScript factory nodes.
const skeleton = `function generated(input: string[][]): string[][] {
  if (!Array.isArray(INPUT) || INPUT.length < 2 || INPUT.length > 128 ||
      !Array.from(INPUT).every(row => Array.isArray(row) && row.length <= 128 &&
        Array.from(row).every(key => typeof key === 'string' && key.length <= 2048)) ||
      JSON.stringify(INPUT).length > 16384) throw Error('BAD_INPUT');
  type Entry = [number, string];
  const rules: Record<string,string> = PAIRS;
  const roots: boolean[] = ROOTS;
  const prefix: Entry[] = [];
  const history: string[][] = [];
  let ticks = 0;
  for (let n = 0; n < INPUT.length; n++) {
    for (const item of INPUT[n]) {
      const pending: Entry[] = [[n === 0 ? 0 : 1, item]];
      while (pending.length) {
        if (++ticks > 65536) throw Error('OPERATION_BUDGET');
        const b = pending.pop()!;
        const a = prefix[prefix.length - 1];
        if (!a) {
          if (roots[b[0]]) prefix.push(b);
          continue;
        }
        const index = a[0] + ':' + b[0] + (a[1] === b[1] ? ':eq' : ':ne');
        const action = rules[index] ?? (a[0] === 0 && b[0] === 0 ? 'keep' : undefined);
        if (action === 'keep') prefix.push(b);
        else if (action !== 'left') {
          prefix.pop();
          if (action === 'right') pending.push(b);
          else if (action === 'swap') {
            if (a[0] === b[0] && a[1] < b[1]) prefix.push(a, b);
            else pending.push(a, b);
          } else if (action !== 'empty') throw Error('UNOBSERVED_TRANSITION');
        }
      }
    }
    if (prefix.length > 128) throw Error('VALUE_BUDGET');
    const state = prefix.map(entry => entry[1]);
    if (n > 0) history.push(state);
    else if (state.length !== INPUT[n].length || state.some((key, i) => key !== INPUT[n][i])) {
      throw Error('INCOMPATIBLE_INITIAL_STATE');
    }
  }
  if (JSON.stringify(history).length > 16384) throw Error('VALUE_BUDGET');
  return history;
}`;

function target(source, symbol) {
  check(typeof source === 'string' && source.length <= 65536, 'TRANSFORM_SOURCE_BUDGET');
  const file = ts.createSourceFile('target.ts', source, ts.ScriptTarget.ES2022, true);
  const [fn] = file.statements;
  const table = t => t && ts.isArrayTypeNode(t) && ts.isArrayTypeNode(t.elementType) &&
    t.elementType.elementType.kind === ts.SyntaxKind.StringKeyword;
  check(!file.parseDiagnostics.length && file.statements.length === 1 && ts.isFunctionDeclaration(fn) &&
    fn.name?.text === symbol && fn.body && !fn.asteriskToken && !fn.typeParameters &&
    fn.modifiers?.length === 1 && fn.modifiers[0].kind === ts.SyntaxKind.ExportKeyword &&
    table(fn.type) && fn.parameters.length === 1, 'UNSUPPORTED_TRANSFORM');
  check(!['Error', 'JSON', 'Array', 'require', 'exports', 'process', 'module'].includes(symbol),
    'TRANSFORM_NAME_COLLISION');
  const [param] = fn.parameters;
  check(ts.isIdentifier(param.name) && table(param.type) && !param.dotDotDotToken && !param.initializer &&
    !param.questionToken && !param.modifiers && !/\/\/|\/\*/.test(fn.body.getText(file)), 'UNSUPPORTED_TRANSFORM');
  // Baseline is a single data expression. Do not run project imports,
  // indirect calls, dynamic properties, assignments or ambient identifiers.
  const allowed = new Set(['slice','map','filter','includes','concat','indexOf','length']);
  function inspect(node, names) {
    if (ts.isIdentifier(node)) return check(names.has(node.text), 'AMBIENT_TRANSFORM');
    if (ts.isNumericLiteral(node) || ts.isStringLiteral(node)) return;
    if (ts.isPropertyAccessExpression(node)) {
      check(allowed.has(node.name.text), 'UNSUPPORTED_TRANSFORM');
      return inspect(node.expression, names);
    }
    if (ts.isElementAccessExpression(node)) {
      check(ts.isNumericLiteral(node.argumentExpression), 'UNSUPPORTED_TRANSFORM');
      return inspect(node.expression, names);
    }
    if (ts.isArrowFunction(node)) {
      const inner = new Set(names);
      for (const arg of node.parameters) {
        check(ts.isIdentifier(arg.name) && !arg.initializer && !arg.modifiers, 'UNSUPPORTED_TRANSFORM');
        inner.add(arg.name.text);
      }
      return inspect(node.body, inner);
    }
    if (ts.isCallExpression(node)) {
      check(ts.isPropertyAccessExpression(node.expression), 'UNSUPPORTED_TRANSFORM');
      inspect(node.expression, names);
      for (const arg of node.arguments) inspect(arg, names);
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) inspect(element, names);
      return;
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return inspect(node.operand, names);
    check(false, 'UNSUPPORTED_TRANSFORM');
  }
  const [statement] = fn.body.statements;
  check(fn.body.statements.length === 1 && ts.isReturnStatement(statement) && statement.expression, 'UNSUPPORTED_TRANSFORM');
  inspect(statement.expression, new Set([param.name.text]));
  return { fn, file, name: param.name.text };
}

function bodyFor(name, rules) {
  const ast = ts.createSourceFile('body.ts', skeleton, ts.ScriptTarget.ES2022, true);
  const f = ts.factory;
  const locals = new Set();
  function collect(n) {
    if (ts.isIdentifier(n)) locals.add(n.text);
    ts.forEachChild(n, collect);
  }
  collect(ast);
  check(!locals.has(name) || name === 'input', 'TRANSFORM_NAME_COLLISION');
  const result = ts.transform(ast.statements[0].body, [context => {
    function visit(node) {
      if (ts.isIdentifier(node)) {
        if (node.text === 'INPUT') return f.createIdentifier(name);
        if (node.text === 'ROOTS') return f.createArrayLiteralExpression(rules.roots.map(x => x ? f.createTrue() : f.createFalse()));
        if (node.text === 'PAIRS') return f.createObjectLiteralExpression(Object.entries(rules.pairs).map(([key,value]) =>
          f.createPropertyAssignment(f.createStringLiteral(key), f.createStringLiteral(value))), true);
      }
      return ts.visitEachChild(node, visit, context);
    }
    return visit;
  }]);
  try {
    return ts.createPrinter({ newLine: ts.NewLineKind.LineFeed }).printNode(ts.EmitHint.Unspecified, result.transformed[0], ast);
  } finally {
    result.dispose();
  }
}

function replay(source, symbol, checks) {
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS, removeComments: true } }).outputText;
  const script = 'const run = (() => {const exports = {};\n' + js +
    '\nreturn exports[' + JSON.stringify(symbol) + '];})();' + '\nconst same = require("node:util").isDeepStrictEqual;\n' +
    'const rows = ' + JSON.stringify(checks) + ';\n' +
    'process.stdout.write(JSON.stringify(rows.map(r => same(run(r.input), r.output))));';
  check(Buffer.byteLength(script) <= 1024 * 1024, 'TRANSFORM_CHECK_BUDGET');
  const proc = spawnSync(process.execPath, ['--experimental-permission','--input-type=commonjs','--max-old-space-size=96','-'],
    { input: script, env: {}, encoding: 'utf8', stdio: 'pipe', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  check(proc.status === 0, 'TRANSFORM_RUN_FAILED');
  return JSON.parse(proc.stdout);
}

export function emitHistoryTransform(program, source, symbol, checks) {
  const { file, fn, name } = target(source, symbol);
  const start = fn.body.getStart(file), end = fn.body.end;
  const after = bodyFor(name, program.rules).replaceAll('\n', source.includes('\r\n') ? '\r\n' : '\n');
  const text = source.slice(0, start) + after + source.slice(end);
  const original = replay(source, symbol, checks);
  check(original.some(ok => !ok), 'NO_COUNTEREXAMPLE');
  check(replay(text, symbol, checks).every(Boolean), 'TRANSFORM_MISMATCH');
  return { text, edit: { start, end, before: source.slice(start, end), after },
    evidence: { beforeHash: hash(source), afterHash: hash(text), checksHash: hash(checks),
      passed: checks.length, baselineFailures: original.filter(ok => !ok).length } };
}
