// Structural operations shared by the TypeScript learner and matcher.
import ts from 'typescript';

export const typeMembers = n =>
  ts.isInterfaceDeclaration(n)
    ? n.members
    : ts.isTypeAliasDeclaration(n) && ts.isTypeLiteralNode(n.type)
      ? n.type.members
      : null;
export const variants = node => (ts.isUnionTypeNode(node) ? node.types : [node]).map(n => n.getText().trim());
export function getContextualOrDeclaredTypeSymbol(checker, node) {
  const context = ts.isObjectLiteralExpression(node) && checker.getContextualType(node);
  const type = context || checker.getTypeAtLocation(node);
  const symbol = checker.getSymbolAtLocation(node);
  const decl = symbol?.valueDeclaration;
  const declared = decl?.type && checker.getTypeFromTypeNode(decl.type);
  for (const t of [context, declared, type]) {
    if (!t) continue;
    const sym = t.aliasSymbol ?? checker.getNonNullableType(t).getSymbol();
    const declaration = sym?.declarations?.[0];
    if (!declaration || !(ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration)))
      continue;
    const sf = declaration.getSourceFile();
    if (!sf.hasNoDefaultLib)
      return { key: sf.fileName + '::' + declaration.pos + '::' + sym.getName(), sym, fileName: sf.fileName };
  }
  return null;
}
export const hasAsyncModifier = node => !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async);
export const eligibleFunction = node =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);
export function findEnclosingFunctionLike(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (eligibleFunction(n)) return n;
    if (ts.isFunctionLike(n) || ts.isClassStaticBlockDeclaration(n) || ts.isClassLike(n) || ts.isSourceFile(n))
      return null;
  }
  return null;
}
export function functionName(fn) {
  return (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) && ts.isVariableDeclaration(fn.parent)
    ? fn.parent.name
    : fn.name;
}
export function buildEnclosingAsyncHeaderHunks(fn, sf) {
  if (!eligibleFunction(fn) || !fn.body || fn.asteriskToken || hasAsyncModifier(fn)) return [];
  const anchor = ts.isArrowFunction(fn)
    ? fn
    : ts.isMethodDeclaration(fn)
      ? fn.name
      : fn.getChildren(sf).find(n => n.kind === ts.SyntaxKind.FunctionKeyword);
  if (!anchor) return [];
  const change = (start, end, replacement) => ({
    fileName: sf.fileName,
    start,
    end,
    replacement,
    roleId: 'enclosing_async_elevation',
  });
  const result = [change(anchor.getStart(sf), anchor.getStart(sf), 'async ')];
  if (fn.type && !/^Promise\s*</.test(fn.type.getText(sf)))
    result.push(change(fn.type.getStart(sf), fn.type.end, 'Promise<' + fn.type.getText(sf) + '>'));
  return result;
}

export function unifiesType(node, pat, env, checker, match, bind) {
  if (pat.op === 'ASYNC_HEADER') {
    return (
      eligibleFunction(node) &&
      !!node.body &&
      !hasAsyncModifier(node) &&
      !!functionName(node) &&
      match(functionName(node), { op: 'SYM_HOLE', id: pat.symVar })
    );
  }
  if (pat.op === 'INTERFACE_PATCH') {
    if (
      !(ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) ||
      !match(node.name, { op: 'SYM_HOLE', id: pat.typeSymVar })
    )
      return false;
    if (pat.action === 'EXTEND_UNION') {
      if (
        !ts.isTypeAliasDeclaration(node) ||
        typeMembers(node) ||
        variants(node.type).includes(pat.addedVariantText)
      )
        return false;
      return bind(pat.baseUnionHoleId, { kind: 'TYPE', node: node.type, text: node.type.getText() });
    }
    const members = typeMembers(node);
    if (!members) return false;
    if (pat.action === 'ADD_MEMBER') return !members.some(m => m.name?.getText() === pat.newMemberName);
    if (pat.action !== 'UPDATE_MEMBER') return false;
    for (const m of members) {
      if (pat.member && m !== pat.member) continue;
      if (
        !ts.isPropertySignature(m) ||
        !m.type ||
        !ts.isIdentifier(m.name) ||
        (pat.requireNonOptional && m.questionToken) ||
        (pat.forbidUnionNullish && variants(m.type).some(v => ['null', 'undefined'].includes(v))) ||
        pat.excludeVariants?.some(v => variants(m.type).includes(v)) ||
        (pat.memberKind !== undefined && m.type.kind !== pat.memberKind) ||
        (pat.wasOptional !== undefined && pat.wasOptional !== !!m.questionToken)
      )
        continue;
      if (pat.propVar && !match(m.name, { op: 'PROP_HOLE', id: pat.propVar })) continue;
      if (
        pat.memberTypeHoleId &&
        !bind(pat.memberTypeHoleId, { kind: 'TYPE', node: m.type, text: m.type.getText() })
      )
        continue;
      env.set('__matchedMemberNode', { kind: 'AST_REF', node: m, text: m.getText() });
      return true;
    }
    return false;
  }
  if (pat.op === 'OBJECT_LITERAL_PATCH') {
    if (!ts.isObjectLiteralExpression(node) || pat.action !== 'ENSURE_DEFAULT_PROP') return false;
    const id = env.get(pat.typeSymVar)?.canonicalKey;
    const prop = env.get(pat.propVar)?.text ?? pat.literalPropName;
    return (
      !!id &&
      !!prop &&
      getContextualOrDeclaredTypeSymbol(checker, node)?.key === id &&
      !node.properties.some(
        p => ts.isSpreadAssignment(p) || (p.name && (ts.isComputedPropertyName(p.name) || p.name.text === prop)),
      )
    );
  }
  if (pat.op === 'SWITCH_PATCH') {
    const id = env.get(pat.typeSymVar)?.canonicalKey;
    if (!id || !ts.isSwitchStatement(node)) return false;
    const expr = node.expression;
    if (pat.discriminant && (!ts.isPropertyAccessExpression(expr) || expr.name.text !== pat.discriminant))
      return false;
    return (
      getContextualOrDeclaredTypeSymbol(checker, pat.discriminant ? expr.expression : expr)?.key === id &&
      !node.caseBlock.clauses.some(c => ts.isCaseClause(c) && c.expression.getText() === pat.variant)
    );
  }
  return false;
}

export function emitStructural(sf, n, role, env, replacement) {
  const p = role.lhsPattern;
  const make = (start, end, value) => ({
    fileName: sf.fileName,
    start,
    end,
    replacement: value,
    roleId: role.roleId,
  });
  if (p.op === 'ASYNC_HEADER')
    return buildEnclosingAsyncHeaderHunks(n, sf).map(h => ({ ...h, roleId: role.roleId }));
  if (p.op === 'INTERFACE_PATCH') {
    if (p.action === 'UPDATE_MEMBER') {
      const m = env.get('__matchedMemberNode').node;
      // Keep readonly, preceding comments, and the existing delimiter.
      return [make(m.name.getStart(sf), m.type.end, replacement.replace(/[;,]\s*$/, ''))];
    }
    if (p.action === 'EXTEND_UNION') return [make(n.type.getStart(sf), n.type.end, replacement)];
    const anchor = ts.isInterfaceDeclaration(n) ? n : n.type;
    const last = typeMembers(n).at(-1);
    const at = anchor.end - 1;
    const sep = last && !/[;,]$/.test(last.getText(sf)) ? '; ' : ' ';
    return [make(at, at, sep + replacement + ' ')];
  }
  if (p.op === 'OBJECT_LITERAL_PATCH') {
    const at = n.end - 1;
    const sep = n.properties.length && !n.properties.hasTrailingComma ? ', ' : ' ';
    return [make(at, at, sep + replacement + ' ')];
  }
  if (p.op === 'SWITCH_PATCH') {
    const at = n.caseBlock.clauses.find(ts.isDefaultClause)?.getStart(sf) ?? n.caseBlock.end - 1;
    return [make(at, at, replacement + ' ')];
  }
  return [make(n.getStart(sf), n.end, replacement)];
}
