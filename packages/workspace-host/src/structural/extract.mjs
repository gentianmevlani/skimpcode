import ts from 'typescript';
import { posix } from 'node:path';

export function check(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

// Read only the supplied snapshot and compiler libraries. Never load project plugins.
export function compile(files) {
  const options = {
    strict: true, noImplicitReturns: true, noEmitOnError: true, types: [], skipLibCheck: false,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, lib: ['lib.es2022.d.ts'],
    moduleResolution: ts.ModuleResolutionKind.Node10, rootDir: '/project', outDir: '/out',
  };
  const host = ts.createCompilerHost(options);
  const lib = posix.dirname(ts.getDefaultLibFilePath(options)) + '/';
  const sources = new Map(Object.entries(files).filter(([path]) => path.endsWith('.ts'))
    .map(([path, text]) => ['/project/' + path, text]));
  check(sources.size && ![...sources.values()].some(s => /@ts-(nocheck|ignore|expect-error)|\/\/\/\s*<reference/.test(s)), 'UNCHECKED_SOURCE');
  const read = host.readFile;
  host.readFile = file => sources.get(file) ?? (file.startsWith(lib) && /^lib\.[\w.-]+\.d\.ts$/.test(file.slice(lib.length)) ? read(file) : undefined);
  host.fileExists = file => host.readFile(file) !== undefined;
  host.directoryExists = dir => dir.startsWith('/project') || dir === lib.slice(0, -1);
  host.getCurrentDirectory = () => '/project';
  host.realpath = p => p;
  const program = ts.createProgram([...sources.keys()], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) throw Object.assign(new Error('STRICT_TYPES_FAILED'), {
    code: 'STRICT_TYPES_FAILED', diagnostic: diagnostics[0].code,
  });
  const emitted = {};
  check(!program.emit(undefined, (file, text) => { emitted[file.slice(5)] = text; }).emitSkipped, 'EMIT_FAILED');
  return { program, emitted };
}

const K = ts.SyntaxKind;
const primitives = new Map([[K.StringKeyword, 'string'], [K.NumberKeyword, 'number'], [K.BooleanKeyword, 'boolean']]);
function dataType(type) {
  if (primitives.has(type?.kind)) return primitives.get(type.kind);
  if (type && ts.isArrayTypeNode(type)) return { array: dataType(type.elementType) };
  if (type && ts.isTypeOperatorNode(type) && type.operator === K.ReadonlyKeyword) return dataType(type.type);
  if (type && ts.isTypeLiteralNode(type)) {
    return { record: Object.fromEntries(type.members.map(m => {
      check(ts.isPropertySignature(m) && !m.questionToken && safeName(m.name), 'UNSUPPORTED_DATA');
      return [m.name.text, dataType(m.type)];
    })) };
  }
  check(false, 'UNSUPPORTED_DATA');
}

function safeName(n) {
  return n && ts.isIdentifier(n) && !['constructor', 'prototype', '__proto__', 'then', 'toJSON'].includes(n.text);
}

function inputType(type) {
  if (!type || !ts.isTypeLiteralNode(type) || !type.members.some(ts.isMethodSignature)) return dataType(type);
  const ports = type.members.map(m => {
    check(ts.isMethodSignature(m) && !m.questionToken && !m.typeParameters && safeName(m.name) &&
      m.type && ts.isTypeReferenceNode(m.type) && m.type.typeName.getText() === 'Promise' &&
      m.type.typeArguments?.length === 1, 'UNSUPPORTED_PORT');
    for (const p of m.parameters) dataType(p.type);
    const output = m.type.typeArguments[0];
    return [m.name.text, output.kind === K.VoidKeyword ? 'void' : dataType(output)];
  });
  check(new Set(ports.map(([name]) => name)).size === ports.length, 'OVERLOADED_PORT');
  return { ports: Object.fromEntries(ports) };
}

const print = ts.createPrinter({ removeComments: true });
const render = (node, sf) => print.printNode(ts.EmitHint.Unspecified, node, sf);
const allowed = new Set([
  K.Block, K.VariableStatement, K.VariableDeclarationList, K.VariableDeclaration, K.Identifier,
  K.IfStatement, K.ReturnStatement, K.ForOfStatement, K.TryStatement, K.CatchClause, K.ThrowStatement,
  K.ContinueStatement, K.BreakStatement, K.ExpressionStatement, K.AwaitExpression, K.CallExpression,
  K.PropertyAccessExpression, K.ParenthesizedExpression, K.BinaryExpression, K.ConditionalExpression,
  K.PrefixUnaryExpression, K.NumericLiteral, K.StringLiteral, K.TrueKeyword, K.FalseKeyword,
  K.ArrayLiteralExpression, K.ObjectLiteralExpression, K.PropertyAssignment, K.NullKeyword,
  K.QuestionToken, K.ColonToken, K.ExclamationToken, K.PlusToken, K.MinusToken, K.AsteriskToken,
  K.SlashToken, K.PercentToken, K.EqualsToken, K.PlusEqualsToken, K.MinusEqualsToken,
  K.AmpersandAmpersandToken, K.BarBarToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken,
  K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken,
]);

// Bind names by declaration identity, never by spelling. Ports may only be
// called directly under await. No global reads, dynamic dispatch or heap writes.
export function inspect(program, path, symbol, imports = new Map()) {
  const sf = program.getSourceFile('/project/' + path);
  const fn = sf?.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === symbol);
  check(fn?.body && !fn.asteriskToken && !fn.typeParameters && fn.type && fn.parameters.length &&
    fn.modifiers?.some(m => m.kind === K.ExportKeyword) && fn.modifiers.every(m => [K.ExportKeyword, K.AsyncKeyword].includes(m.kind)), 'UNSUPPORTED_FUNCTION');
  const async = fn.modifiers.some(m => m.kind === K.AsyncKeyword);
  const ret = fn.type;
  if (async) check(ts.isTypeReferenceNode(ret) && ret.typeName.getText() === 'Promise', 'UNSUPPORTED_RETURN');
  dataType(async ? ret.typeArguments?.[0] : ret);
  const checker = program.getTypeChecker();
  const key = n => checker.getSymbolAtLocation(n);
  const names = new Map(), ports = new Map(), literals = [], calls = new Set();
  const portCalls = [];
  const inputs = fn.parameters.map((p, i) => {
    check(safeName(p.name) && !p.dotDotDotToken && !p.initializer && !p.questionToken, 'UNSUPPORTED_PARAMETER');
    const input = inputType(p.type);
    names.set(key(p.name), 'p' + i);
    if (input.ports) ports.set(key(p.name), input.ports);
    return input;
  });
  function visit(n) {
    check(allowed.has(n.kind), 'UNSUPPORTED_EFFECT');
    if (ts.isVariableDeclaration(n)) {
      check(safeName(n.name) && !n.type && !names.has(key(n.name)), 'UNSUPPORTED_BINDING');
      names.set(key(n.name), 'v' + names.size);
    }
    if (ts.isForOfStatement(n)) {
      check(ts.isVariableDeclarationList(n.initializer) && !n.awaitModifier &&
        checker.isArrayType(checker.getTypeAtLocation(n.expression)), 'UNBOUNDED_ITERATION');
    }
    if (ts.isPrefixUnaryExpression(n)) check([K.MinusToken, K.PlusToken, K.ExclamationToken].includes(n.operator), 'UNSUPPORTED_EFFECT');
    if (ts.isBinaryExpression(n) && [K.EqualsToken, K.PlusEqualsToken, K.MinusEqualsToken].includes(n.operatorToken.kind)) {
      check(ts.isIdentifier(n.left) && names.get(key(n.left))?.startsWith('v'), 'EXTERNAL_WRITE');
    }
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      if (ts.isIdentifier(e) && imports.has(key(e))) {
        check(ts.isAwaitExpression(n.parent), 'UNAWAITED_DEPENDENCY');
        calls.add(imports.get(key(e)));
      } else {
        check(ts.isAwaitExpression(n.parent) && ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) &&
          Object.hasOwn(ports.get(key(e.expression)) ?? {}, e.name.text), 'UNDECLARED_EFFECT');
        portCalls.push({ receiver: names.get(key(e.expression)), member: e.name });
      }
    }
    if (ts.isIdentifier(n)) {
      const parent = n.parent;
      check(safeName(n), 'UNSAFE_MEMBER');
      if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === n) return;
      if (imports.has(key(n))) {
        check(ts.isCallExpression(parent) && parent.expression === n, 'DEPENDENCY_ESCAPE');
        return;
      }
      check(names.has(key(n)), 'AMBIENT_READ');
      if (ports.has(key(n))) check(ts.isPropertyAccessExpression(parent) && ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent ||
        ts.isCallExpression(parent) && imports.has(key(parent.expression)), 'PORT_ESCAPE');
    }
    if (ts.isNumericLiteral(n) || ts.isStringLiteral(n)) {
      check(!ts.isPropertyAssignment(n.parent) || n.parent.name !== n, 'DYNAMIC_KEY');
      literals.push(n);
    }
    ts.forEachChild(n, visit);
  }
  visit(fn.body);
  const body = (replacements, extra = new Map()) => {
    const transform = ts.transform(fn.body, [ctx => {
      function replace(n) {
        // Await binds more tightly than logical negation. Preserve all other
        // parentheses, including grouping that changes evaluation order.
        if (ts.isParenthesizedExpression(n) && ts.isAwaitExpression(n.expression) &&
            ts.isPrefixUnaryExpression(n.parent) && n.parent.operator === K.ExclamationToken) {
          return replace(n.expression);
        }
        if (replacements.has(n)) return ts.factory.createIdentifier(replacements.get(n));
        if (ts.isIdentifier(n) && names.has(key(n))) return ts.factory.createIdentifier(names.get(key(n)));
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && imports.has(key(n.expression))) {
          const stage = imports.get(key(n.expression));
          return ts.factory.createCallExpression(ts.factory.createIdentifier(stage), undefined,
            [...n.arguments.map(replace), ...(extra.get(stage) ?? []).map(s => ts.factory.createIdentifier(s))]);
        }
        if (ts.isIfStatement(n)) {
          const block = s => ts.isBlock(s) ? replace(s) : ts.factory.createBlock([replace(s)], true);
          return ts.factory.updateIfStatement(n, replace(n.expression), block(n.thenStatement), n.elseStatement && block(n.elseStatement));
        }
        return ts.visitEachChild(n, replace, ctx);
      }
      return replace;
    }]);
    const text = render(transform.transformed[0], sf);
    transform.dispose();
    return text;
  };
  const types = fn.parameters.map(p => render(p.type, sf));
  const result = render(ret, sf);
  const shape = JSON.stringify([async, types, result, body(new Map(literals.map((l, i) => [l, 'hole' + i + '_' + l.kind])))]);
  const binding = node => names.get(key(node)) ?? imports.get(key(node));
  return { path, symbol, fn, sf, binding, inputs, types, result, async, shape, body, literals, portCalls, calls: [...calls] };
}

export function tokens(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  let count = 0;
  while (scanner.scan() !== K.EndOfFileToken) count++;
  return count;
}

export function extract(parts) {
  const [base] = parts;
  check(parts.length >= 2 && parts.every(p => p.shape === base.shape), 'INCOMPATIBLE_STRUCTURE');
  const params = base.types.map((type, i) => 'p' + i + ': ' + type);
  const holes = new Map();
  for (const [i, node] of base.literals.entries()) {
    if (parts.some(p => p.literals[i].text !== node.text)) {
      const name = 'h' + holes.size;
      holes.set(node, name);
      params.push(name + (ts.isStringLiteral(node) ? ': string' : ': number'));
    }
  }
  const signature = 'export ' + (base.async ? 'async ' : '') + 'function protocol(' + params.join(', ') + '): ' + base.result;
  const core = signature + ' ' + base.body(holes) + '\n';
  const wrappers = parts.map(p => {
    const args = p.fn.parameters.map(arg => arg.name.text);
    base.literals.forEach((node, i) => { if (holes.has(node)) args.push(p.literals[i].getText(p.sf)); });
    const call = '{ return protocol(' + args.join(', ') + '); }';
    const path = posix.relative(posix.dirname(p.path), 'islx-protocol');
    const imp = "import { protocol } from '" + (path.startsWith('../') ? path : './' + path) + "';\n";
    const source = p.sf.text;
    const saved = tokens(p.fn.body.getText(p.sf)) - tokens(call + imp);
    check(saved > 0, 'NO_COMPRESSION');
    return { path: p.path, saved, text: imp + source.slice(0, p.fn.body.getStart(p.sf)) + call + source.slice(p.fn.body.end) };
  });
  const savedTokens = wrappers.reduce((n, w) => n + w.saved, 0) - tokens(core);
  check(savedTokens > 0, 'NO_COMPRESSION');
  return { core, signature, wrappers, savedTokens, holes: holes.size };
}
