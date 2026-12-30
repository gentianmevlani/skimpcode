// Learn a declaration only when its users and its free variables can be
// resolved in both Programs. Never serialize a path, an entire file, or
// arbitrary teacher statements as an insertion template.
import ts from 'typescript';
import { posix } from 'node:path';
import { singleResult, signatureOf } from './darwin-normal-form.mjs';
const reject = () => {
  throw Error('REJECT_UNBOUND_SYNTHESIS');
};
const printer = ts.createPrinter({ removeComments: true });
const syntax = n => printer.printNode(ts.EmitHint.Unspecified, n, n.getSourceFile());
const same = (a, b) => a.kind === b.kind && syntax(a) === syntax(b);
const exported = n => !!(ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Export);
const binding = n => (ts.isVariableStatement(n) ? n.declarationList.declarations[0] : n);
function walk(n, f) {
  f(n);
  ts.forEachChild(n, c => {
    walk(c, f);
  });
}
function target(checker, n) {
  const s = checker.getSymbolAtLocation(n);
  return s?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
}
function safe(name) {
  return (
    /^[A-Za-z_$][\w$]*$/.test(name) &&
    !['constructor', 'prototype', '__proto__', 'eval', 'require', 'process', 'globalThis', 'Function'].includes(
      name,
    )
  );
}
const members = new Set([
  'trim',
  'toLowerCase',
  'toUpperCase',
  'isArray',
  'round',
  'floor',
  'ceil',
  'max',
  'min',
  'abs',
  'length',
]);
const primitives = new Set([
  'string',
  'number',
  'boolean',
  'unknown',
  'object',
  'null',
  'undefined',
  'void',
  'never',
]);
function primitive(t) {
  return !t || primitives.has(t.getText()) || (ts.isUnionTypeNode(t) && t.types.every(primitive));
}
function declarationTemplate(node, checker, old, sites) {
  const d = binding(node),
    name = d.name.text;
  if (!safe(name) || node.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword)) reject();
  const patches = [[d.name, '?new_sym_0']];
  if (ts.isInterfaceDeclaration(node)) {
    if (
      node.heritageClauses ||
      node.typeParameters ||
      !node.members.length ||
      !node.members.every(
        m =>
          ts.isPropertySignature(m) && ts.isIdentifier(m.name) && safe(m.name.text) && m.type && primitive(m.type),
      )
    )
      reject();
    for (const { preNode: n } of sites)
      if (
        !ts.isTypeLiteralNode(n) ||
        n.members.length !== node.members.length ||
        !n.members.every((m, i) => same(m, node.members[i]))
      )
        reject();
  } else {
    const func = ts.isFunctionDeclaration(node);
    if (
      !func &&
      (!ts.isVariableStatement(node) ||
        !(node.declarationList.flags & ts.NodeFlags.Const) ||
        node.declarationList.declarations.length !== 1)
    )
      reject();
    const fn = func ? node : d.initializer && ts.isArrowFunction(d.initializer) ? d.initializer : null;
    const expr = fn ? singleResult(fn) : d.initializer;
    if (
      !expr ||
      fn?.typeParameters ||
      fn?.asteriskToken ||
      fn?.modifiers?.some(m => m.kind !== ts.SyntaxKind.ExportKeyword) ||
      (!primitive(d.type) && !ts.isTypePredicateNode(d.type))
    )
      reject();
    const params = fn?.parameters ?? [];
    if (
      params.some(
        p =>
          !ts.isIdentifier(p.name) ||
          !safe(p.name.text) ||
          p.initializer ||
          p.dotDotDotToken ||
          !primitive(p.type),
      )
    )
      reject();
    if (
      fn?.type &&
      !primitive(fn.type) &&
      !(
        ts.isTypePredicateNode(fn.type) &&
        primitive(fn.type.type) &&
        !fn.type.assertsModifier &&
        params.some(p => p.name.text === fn.type.parameterName.getText())
      )
    )
      reject();
    const variables = new Set(params.map(p => target(checker, p.name)));
    function check(n) {
      if (ts.isIdentifier(n)) {
        const s = target(checker, n);
        if (!s) reject();
        if (variables.has(s)) return;
        if (s === old?.symbol) {
          patches.push([n, '?sym_0']);
          return;
        }
        if (
          ['Math', 'Array', 'Number', 'String', 'Boolean', 'undefined'].includes(n.text) &&
          s.declarations?.some(d => d.getSourceFile().hasNoDefaultLib)
        )
          return;
        reject();
      }
      if (['0', '1', '-1', 'null', 'true', 'false', "''", '""'].includes(n.getText())) return;
      if (ts.isPropertyAccessExpression(n) && members.has(n.name.text)) {
        const symbol = target(checker, n.name);
        if (!symbol?.declarations?.some(d => d.getSourceFile().hasNoDefaultLib)) reject();
        return check(n.expression);
      }
      if (ts.isCallExpression(n) && !n.typeArguments && !n.questionDotToken) {
        if (ts.isIdentifier(n.expression) && variables.has(target(checker, n.expression))) reject();
        check(n.expression);
        n.arguments.forEach(check);
        return;
      }
      if (ts.isParenthesizedExpression(n)) return check(n.expression);
      if (
        ts.isPrefixUnaryExpression(n) &&
        [ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(n.operator)
      )
        return check(n.operand);
      if (
        ts.isBinaryExpression(n) &&
        ['??', '&&', '||', '+', '-', '*', '/', '===', '!==', '==', '!=', '<', '>', '<=', '>='].includes(
          n.operatorToken.getText(),
        )
      ) {
        check(n.left);
        check(n.right);
        return;
      }
      if (ts.isConditionalExpression(n)) {
        check(n.condition);
        check(n.whenTrue);
        check(n.whenFalse);
        return;
      }
      reject();
    }
    check(expr);
    if (fn && params.some(p => !checker.getSymbolAtLocation(p.name))) reject();
    // A helper cannot capture a different local by shadowing an export.
    if (old && params.some(p => p.name.text === old.symbol.name)) reject();
  }
  const base = node.getStart();
  let text = node.getText();
  if (text.length > 2048 || /\/[*/]|\{\{\?|[\u202a-\u202e]/.test(text)) reject();
  for (const [n, id] of patches.sort(([a], [b]) => b.pos - a.pos))
    text = text.slice(0, n.getStart() - base) + '{{' + id + '}}' + text.slice(n.end - base);
  return text;
}

export function detectWiring(preProgram, postProgram, getSymbol) {
  const pre = preProgram.getTypeChecker(),
    post = postProgram.getTypeChecker();
  const files = preProgram
    .getSourceFiles()
    .filter(f => !f.isDeclarationFile && postProgram.getSourceFile(f.fileName)?.text !== f.text);
  if (files.length < 2) return;
  const added = [],
    newImports = [];
  for (const sf of files) {
    const next = postProgram.getSourceFile(sf.fileName);
    if (!next || postProgram.getSyntacticDiagnostics(next).length) reject();
    const names = new Set(sf.statements.map(n => binding(n).name?.getText()));
    const imports = new Set();
    walk(sf, n => {
      if (ts.isImportSpecifier(n)) imports.add(n.name.text);
    });
    for (const n of next.statements) {
      if (ts.isImportDeclaration(n))
        walk(n, c => {
          if (ts.isImportSpecifier(c) && !imports.has(c.name.text)) newImports.push(target(post, c.name));
        });
      if (
        (ts.isFunctionDeclaration(n) || ts.isVariableStatement(n) || ts.isInterfaceDeclaration(n)) &&
        exported(n) &&
        binding(n).name &&
        ts.isIdentifier(binding(n).name) &&
        !names.has(binding(n).name.text)
      )
        added.push(n);
    }
  }
  if (!added.length && !newImports.length) return;
  if (added.length > 1) reject();
  const declaration = added[0],
    symbol = declaration ? target(post, binding(declaration).name) : newImports[0];
  if (!symbol || !newImports.length || !newImports.every(s => s === symbol) || !safe(symbol.name)) reject();
  const provider = symbol.declarations?.[0]?.getSourceFile().fileName;
  const original = preProgram.getSourceFile(provider);
  if (!original || original.isDeclarationFile) reject();
  const typeOnly = !!(symbol.flags & ts.SymbolFlags.Interface);
  const sites = [];
  function pair(a, b) {
    if (same(a, b)) return;
    const refers = n => ts.isIdentifier(n) && target(post, n) === symbol;
    const use = n =>
      (ts.isCallExpression(n) && refers(n.expression)) ||
      (ts.isTypeReferenceNode(n) && refers(n.typeName)) ||
      refers(n);
    if (use(b) || (ts.isPrefixUnaryExpression(b) && use(b.operand) && a.kind !== b.kind)) {
      if (!(ts.isExpression(a) || ts.isTypeLiteralNode(a))) reject();
      sites.push({ preNode: a, postNode: b, fileName: a.getSourceFile().fileName, newSymbol: symbol });
      return;
    }
    if (a.kind !== b.kind) reject();
    const xs = [],
      ys = [];
    ts.forEachChild(a, n => {
      xs.push(n);
    });
    ts.forEachChild(b, n => {
      ys.push(n);
    });
    if (!xs.length || xs.length !== ys.length) reject();
    xs.forEach((x, i) => pair(x, ys[i]));
  }
  for (const sf of files) {
    const next = postProgram.getSourceFile(sf.fileName);
    const statements = f => f.statements.filter(n => n !== declaration && !ts.isImportDeclaration(n));
    const a = statements(sf),
      b = statements(next);
    if (a.length !== b.length) reject();
    if (sf.fileName === provider) {
      if (!declaration || a.some((n, i) => !same(n, b[i]))) reject();
      continue;
    }
    const start = sites.length;
    a.forEach((n, i) => pair(n, b[i]));
    if (start === sites.length) reject();
  }
  if (!sites.length || sites.length > 64) reject();
  const oldSymbols = new Map();
  for (const site of sites) {
    const refs = (site.referencedExportSymbols = new Set());
    site.declaredExportSymbols = new Set();
    walk(site.preNode, n => {
      if (!ts.isIdentifier(n)) return;
      const s = getSymbol(pre, n);
      if (s?.fileName === provider) {
        oldSymbols.set(s.key, s);
        refs.add(s.key);
      }
    });
  }
  const common = [...oldSymbols.values()].filter(s => sites.every(h => h.referencedExportSymbols.has(s.key)));
  if (common.length > 1) reject();
  const old = common[0];
  const oldPost =
    old &&
    post
      .getExportsOfModule(post.getSymbolAtLocation(postProgram.getSourceFile(provider)))
      .find(s => s.name === old.sym.name);
  const template = declaration
    ? declarationTemplate(declaration, post, oldPost && { symbol: oldPost }, sites)
    : null;
  return {
    sites,
    key: old?.key,
    name: symbol.name,
    typeOnly,
    template,
    contract: old?.sym.valueDeclaration && signatureOf(pre, old.sym.valueDeclaration),
  };
}

export function relativeImport(path, provider, name, typeOnly, existing) {
  const relative = posix.relative(posix.dirname(path), provider).replace(/\.[jt]s$/, '');
  if (!relative || !/^[-\w./]+$/.test(relative)) return;
  const spec = existing?.startsWith('.') ? existing : relative.startsWith('../') ? relative : './' + relative;
  return 'import ' + (typeOnly ? 'type ' : '') + '{ ' + name + ' } from ' + JSON.stringify(spec) + ';\n';
}
