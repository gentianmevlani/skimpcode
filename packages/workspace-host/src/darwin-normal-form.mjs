// Read-only projections. Preserve original nodes, source offsets and evaluation
// order. Only a checker-proven binding may stand in for an imported call.
import ts from 'typescript';
import { eligibleFunction, findEnclosingFunctionLike, hasAsyncModifier } from './darwin-structural.mjs';

export function unparenthesize(n) {
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
}
export function singleResult(fn) {
  if (!fn?.body) return;
  if (!ts.isBlock(fn.body)) return fn.body;
  const [s] = fn.body.statements;
  if (fn.body.statements.length === 1 && ts.isReturnStatement(s)) return s.expression;
}

// Treat only value arms as return leaves. A conditional's test is never a
// replacement site. Do not climb out of nested functions.
export function returnOwner(node) {
  if (!ts.isExpression(node) || ts.isConditionalExpression(node)) return;
  let n = node;
  while (
    n.parent &&
    (ts.isParenthesizedExpression(n.parent) || (ts.isConditionalExpression(n.parent) && n.parent.condition !== n))
  )
    n = n.parent;
  if (!n.parent) return;
  if (ts.isReturnStatement(n.parent)) return findEnclosingFunctionLike(n.parent);
  if (ts.isArrowFunction(n.parent) && n.parent.body === n) return n.parent;
}
export function resultArms(fn) {
  const expr = singleResult(fn);
  if (expr) {
    const e = unparenthesize(expr);
    if (ts.isConditionalExpression(e)) return { test: e.condition, arms: [e.whenTrue, e.whenFalse] };
    return { arms: [expr] };
  }
  if (!fn?.body || !ts.isBlock(fn.body)) return;
  const statements = fn.body.statements;
  const [branch, fallthrough] = statements;
  if (!branch || !ts.isIfStatement(branch) || statements.length !== (branch.elseStatement ? 1 : 2)) return;
  const value = s => {
    if (ts.isBlock(s) && s.statements.length === 1) s = s.statements[0];
    if (ts.isReturnStatement(s)) return s.expression;
  };
  const arms = [value(branch.thenStatement), value(branch.elseStatement ?? fallthrough)];
  if (arms.every(Boolean)) return { test: branch.expression, arms };
}

const uses = new WeakMap();
export function singleConstUse(call, checker) {
  if (uses.has(call)) return uses.get(call);
  const decl = call.parent;
  if (
    !ts.isVariableDeclaration(decl) ||
    decl.initializer !== call ||
    !ts.isIdentifier(decl.name) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const) ||
    decl.parent.declarations.length !== 1
  )
    return;
  const statement = decl.parent.parent,
    block = statement.parent;
  if (!ts.isBlock(block)) return;
  const next = block.statements[block.statements.indexOf(statement) + 1];
  if (!next || !ts.isReturnStatement(next)) return;
  const sym = checker.getSymbolAtLocation(decl.name);
  if (!sym) return;
  const found = [];
  function visit(n) {
    if (
      ts.isIdentifier(n) &&
      n !== decl.name &&
      n.text === decl.name.text &&
      checker.getSymbolAtLocation(n) === sym
    )
      found.push(n);
    ts.forEachChild(n, visit);
  }
  visit(block);
  const use = found[0];
  const valid =
    found.length === 1 &&
    use.pos >= next.pos &&
    use.end <= next.end &&
    findEnclosingFunctionLike(use) === findEnclosingFunctionLike(call);
  uses.set(call, valid ? use : null);
  return uses.get(call);
}
export function boundCall(id, checker) {
  if (!ts.isIdentifier(id)) return;
  const decl = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (
    decl &&
    ts.isVariableDeclaration(decl) &&
    decl.initializer &&
    ts.isCallExpression(decl.initializer) &&
    singleConstUse(decl.initializer, checker) === id
  )
    return decl.initializer;
}

// Follow exactly one pure forwarding declaration. No reordering, defaults,
// rest/spread, effects, dynamic property lookup or textual name fallback.
export function forwardedCall(checker, symbol) {
  const d = symbol?.sym.valueDeclaration;
  if (!d) return;
  const variable = ts.isVariableDeclaration(d);
  if (variable && !(d.parent.flags & ts.NodeFlags.Const)) return;
  const fn = variable ? d.initializer : d;
  if (!fn || !eligibleFunction(fn) || hasAsyncModifier(fn) || fn.asteriskToken) return;
  const result = singleResult(fn),
    call = result && unparenthesize(result);
  if (
    !call ||
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    call.arguments.length !== fn.parameters.length
  )
    return;
  if (
    !fn.parameters.every(
      (p, i) =>
        ts.isIdentifier(p.name) &&
        !p.initializer &&
        !p.dotDotDotToken &&
        ts.isIdentifier(call.arguments[i]) &&
        checker.getSymbolAtLocation(p.name) === checker.getSymbolAtLocation(call.arguments[i]),
    )
  )
    return;
  if (ts.isIdentifier(call.expression) || ts.isPropertyAccessExpression(call.expression)) return call;
}

export function contractShape(checker, t, depth = 0) {
  if (!t || depth > 4) return 'dynamic';
  const inner = x => contractShape(checker, x, depth + 1);
  if (t.isUnion()) return [...new Set(t.types.map(inner))].sort().join('|');
  for (const [flag, name] of [
    ['StringLike', 'string'],
    ['NumberLike', 'number'],
    ['BooleanLike', 'boolean'],
    ['Null', 'null'],
    ['Undefined', 'undefined'],
    ['Void', 'void'],
    ['Never', 'never'],
    ['BigIntLike', 'bigint'],
    ['TypeParameter', 'T'],
    ['Unknown', 'dynamic'],
    ['Any', 'dynamic'],
  ]) {
    if (t.flags & ts.TypeFlags[flag]) return name;
  }
  const promised = checker.getPromisedTypeOfPromise(t);
  if (promised) return 'Promise<' + inner(promised) + '>';
  if (checker.isArrayType(t)) return 'array<' + inner(checker.getTypeArguments(t)[0]) + '>';
  if (t.getCallSignatures().length) return 'function';
  const fields = t.getProperties();
  if (fields.length > 12) return 'dynamic';
  return (
    'object<' +
    fields
      .map(p => (p.flags & ts.SymbolFlags.Optional ? '?' : '') + inner(checker.getTypeOfSymbol(p)))
      .sort()
      .join(',') +
    '>'
  );
}
const contracts = new WeakMap();
export function signatureOf(checker, fn) {
  if (!fn || !eligibleFunction(fn) || !fn.body) return;
  if (contracts.has(fn)) return contracts.get(fn);
  const sig = checker.getSignatureFromDeclaration(fn);
  if (!sig) return;
  const result = {
    params: fn.parameters.map(n => contractShape(checker, checker.getTypeAtLocation(n))),
    output: contractShape(checker, checker.getReturnTypeOfSignature(sig)),
  };
  contracts.set(fn, result);
  return result;
}
export function providerDelta(pre, post, a, b) {
  const lhs = signatureOf(pre, a),
    rhs = signatureOf(post, b);
  if (!lhs || !rhs || JSON.stringify(lhs.params) !== JSON.stringify(rhs.params)) return;
  return { params: lhs.params, before: lhs.output, after: rhs.output };
}
export function acceptsInput(checker, fn, delta) {
  const sig = signatureOf(checker, fn);
  return sig?.output === delta.before && JSON.stringify(sig.params) === JSON.stringify(delta.params);
}
// Only introduce a contract annotation that can be expressed from the local
// target type. Inferred return types remain inferred.
export function annotationEdit(fn, delta, roleId) {
  if (!fn.type || delta.before === delta.after) return;
  const type = fn.type,
    source = type.getSourceFile();
  if (delta.after !== [delta.before, 'null'].sort().join('|')) return;
  const printed =
    ts.isFunctionTypeNode(type) || ts.isConditionalTypeNode(type) ? '(' + type.getText() + ')' : type.getText();
  return {
    fileName: source.fileName,
    roleId,
    start: type.getStart(),
    end: type.end,
    replacement: printed + ' | null',
  };
}
