// Learn a star of linked syntax edits from two immutable TS Programs.
// Operators carry patterns and data, never host callbacks or source files.
import ts from 'typescript';
import { detectWiring } from './darwin-wiring.mjs';
import { alignStatements } from './darwin-alignment.mjs';
import { sign } from 'node:crypto';
import { canonicalJson, sha256Hex } from '../../sdk/src/receipt.mjs';
import {
  getCanonicalSymbol,
  forwardedSymbol,
  getContextualOrDeclaredTypeSymbol,
  significantChildren as children,
  unwrapParens as unwrap,
  isExportedSymbol,
  matchAndInstantiateMultiFileOperator,
} from './darwin-multifile-matcher.mjs';
import { eligibleFunction, functionName, hasAsyncModifier, typeMembers, variants } from './darwin-structural.mjs';
import { boundCall, providerDelta, resultArms, returnOwner } from './darwin-normal-form.mjs';

const frozen = new Set(
  (
    'Number String Boolean Array Object Math Promise JSON BigInt RegExp Error TypeError RangeError Map Set ' +
    'isFinite isNaN parseInt parseFloat round floor ceil abs max min trunc sign length size map filter reduce every some find ' +
    'findIndex includes indexOf slice trim split join push concat keys values entries from all resolve reject undefined NaN Infinity'
  ).split(' '),
);
const sentinels = new Set(['0', '1', '-1', '""', "''", 'null', 'undefined', 'false', 'true', '[]', '{}']);
const reject = () => {
  throw Error('REJECT_UNBOUND_SYNTHESIS');
};
const propPosition = n =>
  (ts.isPropertyAccessExpression(n.parent) ||
    ts.isPropertyAssignment(n.parent) ||
    ts.isPropertySignature(n.parent)) &&
  n.parent.name === n;
const slot = id => '{{' + id + '}}';
const raw = template => ({ op: 'RAW_TEMPLATE', template });
const isType = n => ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n);
const printer = ts.createPrinter({ removeComments: true });
const printable = n => printer.printNode(ts.EmitHint.Unspecified, n, n.getSourceFile());
const same = (a, b) => a.kind === b.kind && (a.getText() === b.getText() || printable(a) === printable(b));
const fnFrom = n =>
  eligibleFunction(n)
    ? n
    : ts.isVariableStatement(n) && n.declarationList.declarations.length === 1
      ? n.declarationList.declarations[0].initializer
      : null;
const symbolId = (checker, n) => getCanonicalSymbol(checker, n)?.key;
function traverse(n, visit) {
  visit(n);
  ts.forEachChild(n, k => {
    traverse(k, visit);
  });
}
function trait(checker, n) {
  const t = checker.getTypeAtLocation(n);
  const flags = (t.isUnion() ? t.types : [t]).reduce((f, v) => f | v.flags, 0);
  if (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) return 'NULLABLE';
  if (flags & ts.TypeFlags.NumberLike) return 'NUMBER_LIKE';
  if (flags & ts.TypeFlags.StringLike) return 'STRING_LIKE';
  if (checker.getPromisedTypeOfPromise(t)) return 'PROMISE_LIKE';
}

// Declaration positions can shift after a preceding edit. Use the canonical
// module and lexical declaration path for cross-Program leaf correspondence.
function identity(checker, n) {
  const s = getCanonicalSymbol(checker, n);
  if (!s) return 'name:' + n.getText();
  const scope = [];
  for (let d = s.sym.valueDeclaration ?? s.sym.declarations?.[0]; d && !ts.isSourceFile(d); d = d.parent) {
    if (d.name && ts.isIdentifier(d.name)) scope.push(d.name.text);
    else if (ts.isBlock(d)) scope.push(children(d.parent).indexOf(d));
  }
  return JSON.stringify([s.fileName, s.sym.getName(), scope]);
}
function merkle(root, checker) {
  const hashes = new Map(),
    nodes = new Map();
  function visit(rawNode) {
    const n = unwrap(rawNode);
    const kids = children(n);
    const atom = ts.isIdentifier(n)
      ? identity(checker, n)
      : ts.isBinaryExpression(n)
        ? n.operatorToken.getText()
        : ts.isStringLiteral(n)
          ? n.text
          : kids.length
            ? (n.operator ?? null)
            : n.getText();
    const key = sha256Hex([n.kind, atom, kids.map(visit)]);
    hashes.set(n, key);
    if (!nodes.has(key)) nodes.set(key, n);
    return key;
  }
  visit(root);
  return { hash: n => hashes.get(unwrap(n)), nodes };
}

// A teacher may lift an await into a local. Recover the input call only
// when substituting that single use reconstructs the original statement.
function awaitedTemporary(before, declaration, use) {
  if (
    !ts.isVariableStatement(declaration) ||
    !(declaration.declarationList.flags & ts.NodeFlags.Const) ||
    declaration.declarationList.declarations.length !== 1
  )
    return null;
  const { name, initializer } = declaration.declarationList.declarations[0];
  if (
    !ts.isIdentifier(name) ||
    !initializer ||
    !ts.isAwaitExpression(initializer) ||
    !ts.isCallExpression(initializer.expression)
  )
    return null;
  let call;
  function equal(a, b) {
    a = unwrap(a);
    b = unwrap(b);
    if (ts.isIdentifier(b) && b.text === name.text && !propPosition(b)) {
      if (call || !same(a, initializer.expression)) return false;
      call = a;
      return true;
    }
    if (a.kind !== b.kind || a.operator !== b.operator || ts.isFunctionLike(a)) return false;
    const left = children(a),
      right = children(b);
    if (!left.length) return same(a, b);
    return left.length === right.length && left.every((n, i) => equal(n, right[i]));
  }
  return equal(before, use) && call ? { sPre: call, sPost: initializer } : null;
}

export function peelConsumerAsyncElevation(preNode, postNode) {
  const a = fnFrom(preNode),
    b = fnFrom(postNode);
  if (!a?.body || !b?.body || hasAsyncModifier(a) || !hasAsyncModifier(b)) return { peeled: false };
  const rows = n => (ts.isBlock(n.body) ? [...n.body.statements] : [n.body]);
  const l = rows(a),
    r = rows(b);
  const innerStatementPairs = [];
  let j = 0;
  for (const sPre of l) {
    if (!r[j]) return { peeled: false };
    if (same(sPre, r[j])) {
      j++;
      continue;
    }
    const lifted = r[j + 1] && awaitedTemporary(sPre, r[j], r[j + 1]);
    if (lifted) {
      innerStatementPairs.push(lifted);
      j += 2;
    } else innerStatementPairs.push({ sPre, sPost: r[j++] });
  }
  if (j !== r.length) return { peeled: false };
  return {
    peeled: true,
    enclosingEffect: 'ENSURE_ENCLOSING_ASYNC',
    transitiveAsync: true,
    innerStatementPairs,
  };
}
function tighten(a, b) {
  while (
    a.kind === b.kind &&
    !isType(a) &&
    !ts.isCallExpression(a) &&
    !ts.isObjectLiteralExpression(a) &&
    !ts.isSwitchStatement(a) &&
    !ts.isPropertyAccessExpression(a) &&
    !ts.isElementAccessExpression(a)
  ) {
    if (ts.isBinaryExpression(a) && a.operatorToken.kind !== b.operatorToken.kind) break;
    const l = children(a),
      r = children(b);
    if (l.length !== r.length || !l.length) break;
    const changed = l.flatMap((n, i) => (same(n, r[i]) ? [] : [i]));
    if (changed.length !== 1) break;
    a = l[changed[0]];
    b = r[changed[0]];
  }
  return [unwrap(a), b];
}
export function extractChangedAstPairs(preSf, postSf, preChecker, postChecker) {
  if (preSf.text === postSf.text) return [];
  const pairs = [];
  const collect = (a, b, declared, effect = {}) => {
    if (same(a, b)) return;
    let [preNode, postNode] = effect.insertBefore ? [a, b] : tighten(a, b);
    // Learn the call, not its accidental surrounding arithmetic or projection.
    if (effect.enclosingEffect) {
      const calls = [],
        waits = [];
      traverse(preNode, n => {
        if (ts.isCallExpression(n)) calls.push(n);
      });
      traverse(postNode, n => {
        if (ts.isAwaitExpression(n)) waits.push(n);
      });
      const changes = waits.map(w => [calls.find(c => same(c, w.expression)), w]);
      if (changes.length && changes.every(([c]) => c)) {
        if (changes.length > 1) {
          for (const [c, w] of changes) collect(c, w, declared, effect);
          return;
        }
        [preNode, postNode] = changes[0];
      }
    }
    // A single-use immutable temporary and its initializer occupy the same
    // value slot. Keep the target reference for emission, never inline it.
    const aliases = new Map(),
      refs = new Set();
    if (!effect.enclosingEffect)
      traverse(preNode, n => {
        const call = boundCall(n, preChecker);
        if (!call || call.typeArguments || call.questionDotToken) return;
        traverse(postNode, v => {
          const init = boundCall(v, postChecker);
          if (!init || !same(call, init) || identity(preChecker, n) !== identity(postChecker, v)) return;
          aliases.set(n, { call, use: v });
          const direct = getCanonicalSymbol(preChecker, call.expression);
          if (direct) refs.add(direct.key);
          const via = forwardedSymbol(preChecker, direct);
          if (via) refs.add(via.key);
        });
      });
    traverse(preNode, n => {
      if (ts.isCallExpression(n)) {
        const via = forwardedSymbol(preChecker, getCanonicalSymbol(preChecker, n.expression));
        if (via) refs.add(via.key);
      }
      if (ts.isIdentifier(n)) {
        const s = getCanonicalSymbol(preChecker, n);
        if (s && !s.isBuiltin) refs.add(s.key);
      }
      const expr = ts.isObjectLiteralExpression(n)
        ? n
        : ts.isPropertyAccessExpression(n) || ts.isSwitchStatement(n)
          ? n.expression
          : null;
      const type = expr && getContextualOrDeclaredTypeSymbol(preChecker, expr);
      if (type) refs.add(type.key);
    });
    pairs.push({
      fileName: preSf.fileName,
      preSf,
      postSf,
      preNode,
      postNode,
      aliases,
      referencedExportSymbols: refs,
      declaredExportSymbols: declared,
      ...effect,
    });
  };
  if (preSf.statements.length !== postSf.statements.length) reject();
  function pair(a, b) {
    if (same(a, b)) return;
    if (ts.isClassDeclaration(a) && ts.isClassDeclaration(b) && a.members.length === b.members.length) {
      a.members.forEach((m, i) => pair(m, b.members[i]));
      return;
    }
    const fa = fnFrom(a),
      fb = fnFrom(b);
    const name =
      fa && eligibleFunction(fa)
        ? functionName(fa)
        : isType(a)
          ? a.name
          : ts.isVariableStatement(a)
            ? a.declarationList.declarations[0].name
            : null;
    const symbol = name && getCanonicalSymbol(preChecker, name);
    const declared = new Set(isExportedSymbol(preChecker, symbol) ? [symbol.key] : []);
    const typeDelta = providerDelta(preChecker, postChecker, fa, fb);
    const meta = typeDelta ? { typeDelta } : {};
    const effect = peelConsumerAsyncElevation(a, b);
    if (effect.peeled) {
      if (!effect.innerStatementPairs.length) collect(a, b, declared, { asyncHeader: true, ...meta });
      else
        for (const { sPre, sPost } of effect.innerStatementPairs)
          collect(sPre, sPost, declared, { enclosingEffect: effect.enclosingEffect, transitiveAsync: true });
      return;
    }
    if (
      fa?.body &&
      fb?.body &&
      eligibleFunction(fa) &&
      eligibleFunction(fb) &&
      typeDelta &&
      hasAsyncModifier(fa) === hasAsyncModifier(fb)
    ) {
      const left = resultArms(fa),
        right = resultArms(fb);
      if (left && right && left.arms.length === right.arms.length && (!left.test || same(left.test, right.test))) {
        left.arms.forEach((x, i) => collect(x, right.arms[i], declared, meta));
        return;
      }
    }
    if (fa?.body && fb?.body && ts.isBlock(fa.body) && ts.isBlock(fb.body) && sameExceptBody(fa, fb)) {
      const left = fa.body.statements,
        right = fb.body.statements;
      const gaps = alignStatements(
        left,
        right,
        n => merkle(n, n.getSourceFile() === preSf ? preChecker : postChecker).hash(n),
        same,
      );
      const guard = g =>
        !g.before.length &&
        g.after.length === 1 &&
        g.next &&
        ts.isIfStatement(g.after[0]) &&
        !g.after[0].elseStatement &&
        ts.isReturnStatement(g.after[0].thenStatement);
      if (gaps?.every(g => g.before.length === g.after.length || guard(g))) {
        for (const g of gaps) {
          if (guard(g)) collect(g.next, g.after[0], declared, { ...meta, insertBefore: true });
          else g.before.forEach((s, i) => collect(s, g.after[i], declared, meta));
        }
      } else collect(a, b, declared, meta);
    } else collect(a, b, declared, meta);
  }
  function sameExceptBody(a, b) {
    const prefix = n => n.getSourceFile().text.slice(n.getStart(), n.body.getStart()).trim();
    return prefix(a) === prefix(b);
  }
  preSf.statements.forEach((s, i) => pair(s, postSf.statements[i]));
  return pairs;
}

function allocator() {
  const props = new Map(),
    constraints = {},
    builtins = new Set();
  function prop(name) {
    if (!props.has(name)) {
      const id = '?prop_' + props.size;
      props.set(name, id);
      constraints[id] = { kind: 'PROP' };
    }
    return props.get(name);
  }
  return { props, prop, constraints, builtins };
}
function compilePair(h, pre, post, anchor, alloc, prefix, typeMode = false) {
  const a = merkle(h.preNode, pre),
    b = merkle(h.postNode, post);
  const holes = new Map(),
    symbols = new Map(),
    argumentsByHash = new Map(),
    bound = new Set();
  const counts = {};
  const idFor = (kind, extra = {}) => {
    const id = '?' + kind + '_' + prefix + '_' + (counts[kind] ?? 0);
    counts[kind] = (counts[kind] ?? 0) + 1;
    alloc.constraints[id] = extra;
    return id;
  };
  const shared = n =>
    (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) &&
    (symbolId(pre, n) === anchor ||
      (ts.isCallExpression(n.parent) &&
        n.parent.expression === n &&
        forwardedSymbol(pre, getCanonicalSymbol(pre, n))?.key === anchor));
  const contains = new Set(),
    captures = new Map();
  traverse(h.preNode, n => {
    if (shared(n) || h.aliases?.has(n)) for (let p = n; p && p !== h.preNode.parent; p = p.parent) contains.add(p);
  });
  const builtin = (n, c) => {
    if (!ts.isIdentifier(n)) return false;
    const sym = getCanonicalSymbol(c, n);
    return sym ? sym.isBuiltin : frozen.has(n.text);
  };
  const freeze = n => ({ op: 'NODE', kind: n.kind, token: n.getText() });
  const callKey = (n, m) => JSON.stringify(n.arguments.map(arg => m.hash(arg)));
  function pattern(input) {
    const n = unwrap(input),
      hash = a.hash(n);
    const alias = h.aliases?.get(n);
    if (alias && shared(alias.call.expression)) {
      const captureCall = idFor('result', { kind: 'EXPR' });
      captures.set(alias.use, captureCall);
      return {
        op: 'NODE',
        kind: ts.SyntaxKind.CallExpression,
        captureCall,
        children: [pattern(alias.call.expression), { op: 'ARGS_REST', id: idFor('args', { kind: 'ARGS' }) }],
      };
    }
    if (shared(n))
      return {
        op: 'SYM_HOLE',
        id: '?sym_0',
        ...(!h.enclosingEffect && ts.isCallExpression(n.parent) ? { forward: true } : {}),
      };
    if (ts.isIdentifier(n) && builtin(n, pre)) {
      alloc.builtins.add(n.text);
      return freeze(n);
    }
    if (ts.isIdentifier(n) && propPosition(n)) {
      const id = alloc.prop(n.text);
      bound.add(id);
      return { op: 'PROP_HOLE', id };
    }
    const literal = ts.isStringLiteral(n) || ts.isNumericLiteral(n);
    if (literal && sentinels.has(n.getText())) return freeze(n);
    if (
      !contains.has(n) &&
      b.nodes.has(hash) &&
      ts.isExpression(n) &&
      !(typeMode && ts.isPropertyAccessExpression(n)) &&
      !sentinels.has(n.getText())
    ) {
      if (!holes.has(hash)) {
        const typeTrait = trait(pre, n);
        const id = idFor(literal ? 'T' : ts.isIdentifier(n) ? 'id' : 'expr', {
          kind: literal ? 'LITERAL_PASSTHROUGH' : 'EXPR',
          ...(h.insertBefore ? { syntaxKind: n.kind } : {}),
          ...(literal ? { syntaxKind: n.kind } : {}),
          ...(typeTrait ? { typeTrait } : {}),
        });
        holes.set(hash, id);
      }
      return { op: 'HOLE', id: holes.get(hash) };
    }
    if (ts.isCallExpression(n) && shared(n.expression) && !n.typeArguments && !n.questionDotToken) {
      const key = callKey(n, a);
      const found = [...b.nodes.values()].some(p => ts.isCallExpression(p) && callKey(p, b) === key);
      if (found) {
        const args = idFor('args', { kind: 'ARGS' });
        argumentsByHash.set(key, args);
        const value = !h.enclosingEffect && [...b.nodes.values()].find(p => ts.isCallExpression(p) && same(p, n));
        if (value) captures.set(value, idFor('result', { kind: 'EXPR' }));
        return {
          op: 'NODE',
          kind: n.kind,
          children: [pattern(n.expression), { op: 'ARGS_REST', id: args }],
          ...(h.enclosingEffect ? { forbidParentAwait: true } : value ? { captureCall: captures.get(value) } : {}),
        };
      }
    }
    if (ts.isIdentifier(n)) {
      const key = identity(pre, n);
      if (!symbols.has(key)) symbols.set(key, idFor('id', { kind: 'SYMBOL' }));
      return { op: 'SYM_HOLE', id: symbols.get(key) };
    }
    const kids = children(n);
    if (!kids.length) {
      if (literal && !sentinels.has(n.getText())) reject();
      return freeze(n);
    }
    const result = { op: 'NODE', kind: n.kind, children: kids.map(pattern) };
    if (ts.isBinaryExpression(n)) result.token = n.operatorToken.getText();
    if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) result.operator = n.operator;
    if (ts.isPropertyAccessExpression(n)) {
      const obj = result.children[0],
        prop = result.children.at(-1);
      if (typeMode && getContextualOrDeclaredTypeSymbol(pre, n.expression)?.key === anchor)
        result.typeSymVar = '?type_sym_0';
      if (
        obj.op === 'HOLE' &&
        prop.op === 'PROP_HOLE' &&
        pre.getNonNullableType(pre.getTypeAtLocation(n.expression)).getProperty(n.name.text)
      )
        alloc.constraints[obj.id].relatedPropVar = prop.id;
    }
    return result;
  }
  const lhsPattern = pattern(h.preNode);
  const local = new Set();
  traverse(h.postNode, n => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) local.add(identity(post, n.name));
  });
  const patches = [];
  const put = (n, id) => {
    patches.push([n.getStart(), n.end, slot(id)]);
  };
  const ref = [...h.referencedExportSymbols].includes(anchor) || h.declaredExportSymbols.has(anchor);
  const original = new Set();
  traverse(h.preNode, n => {
    if (shared(n)) original.add(identity(pre, n));
  });
  function scan(input) {
    const n = unwrap(input),
      hash = b.hash(n);
    if (h.newSymbol && ts.isIdentifier(n) && getCanonicalSymbol(post, n)?.sym === h.newSymbol)
      return put(n, '?new_sym_0');
    if (captures.has(n)) return put(n, captures.get(n));
    if (ts.isPropertyAccessExpression(n) && ref && original.has(identity(post, n))) return put(n, '?sym_0');
    if (holes.has(hash)) return put(n, holes.get(hash));
    if (ts.isCallExpression(n) && argumentsByHash.has(callKey(n, b))) {
      scan(n.expression);
      const id = argumentsByHash.get(callKey(n, b));
      patches.push([n.arguments.pos, n.arguments.end, slot(id)]);
      return;
    }
    if (ts.isIdentifier(n)) {
      const key = identity(post, n);
      if (ref && original.has(key)) return put(n, '?sym_0');
      if (builtin(n, post)) {
        alloc.builtins.add(n.text);
        return;
      }
      if (propPosition(n)) {
        const id = alloc.props.get(n.text);
        if (!bound.has(id) && !(typeMode && id)) reject();
        return put(n, id);
      }
      if (symbols.has(key)) return put(n, symbols.get(key));
      if (local.has(key)) return;
      reject();
    }
    if ((ts.isStringLiteral(n) || ts.isNumericLiteral(n)) && !sentinels.has(n.getText())) reject();
    if (
      ts.isTemplateLiteralToken(n) ||
      ts.isRegularExpressionLiteral(n) ||
      ts.isBigIntLiteral(n) ||
      n.kind === ts.SyntaxKind.ImportKeyword ||
      n.kind === ts.SyntaxKind.ThisKeyword
    )
      reject();
    ts.forEachChild(n, scan);
  }
  scan(h.postNode);
  const offset = h.postNode.getStart();
  let text = h.postNode.getText();
  if (/\/[*/]|\{\{\?/.test(text)) reject();
  for (const [start, end, value] of patches.sort((x, y) => y[0] - x[0]))
    text = text.slice(0, start - offset) + value + text.slice(end - offset);
  let guardId = 0;
  function guard(input) {
    const n = unwrap(input);
    if (
      (ts.isIdentifier(n) && !builtin(n, post)) ||
      ((ts.isNumericLiteral(n) || ts.isStringLiteral(n)) && !sentinels.has(n.getText()))
    )
      return { op: 'HOLE', id: '?guard_' + guardId++ };
    const kids = children(n);
    if (!kids.length) return freeze(n);
    return {
      op: 'NODE',
      kind: n.kind,
      children: kids.map(guard),
      ...(ts.isBinaryExpression(n) ? { token: n.operatorToken.getText() } : {}),
      ...(ts.isPrefixUnaryExpression(n) ? { operator: n.operator } : {}),
    };
  }
  if (h.enclosingEffect && !text.startsWith('(')) text = '(' + text + ')';
  return {
    lhsPattern,
    rhsTemplate: raw(text),
    rhsGuardPattern: guard(h.postNode),
    ...(h.insertBefore ? { insertBefore: true } : {}),
    ...(h.enclosingEffect ? { enclosingEffect: h.enclosingEffect, transitiveAsync: true } : {}),
  };
}
const provider = { roleId: 'role_provider', quantifier: 'EXACT_ONE' };
const simpleName = n => ts.isIdentifier(n) && !['__proto__', 'constructor', 'prototype'].includes(n.text);
const literalVariant = text => /^(?:'[\w-]{1,48}'|"[\w-]{1,48}"|true|false|-?\d{1,8})$/.test(text);
const unchangedPlusOne = (a, b) => {
  if (a.length + 1 !== b.length) reject();
  const rest = [...b];
  for (const old of a) {
    const at = rest.findIndex(
      v =>
        same(v, old) ||
        (ts.isPropertySignature(v) &&
          ts.isPropertySignature(old) &&
          v.getText().replace(/[;,]$/, '') === old.getText().replace(/[;,]$/, '')),
    );
    if (at < 0) reject();
    rest.splice(at, 1);
  }
  return rest[0];
};

export function tryExtractTypeProviderRole({
  preNode: a,
  postNode: b,
  preChecker,
  allocator: alloc = allocator(),
}) {
  if (!isType(a) || a.kind !== b.kind || !same(a.name, b.name)) return null;
  const anchorCanonicalSymKey = symbolId(preChecker, a.name);
  if (!anchorCanonicalSymKey) return null;
  const typeSymVar = '?type_sym_0';
  const role = (action, params, text) => ({
    anchorCanonicalSymKey,
    role: {
      ...provider,
      lhsPattern: { op: 'INTERFACE_PATCH', action, typeSymVar, ...params },
      rhsTemplate: raw(text),
    },
  });
  const left = typeMembers(a),
    right = typeMembers(b);
  if (!left || !right) {
    if (!ts.isTypeAliasDeclaration(a) || !ts.isUnionTypeNode(b.type)) return null;
    const added = unchangedPlusOne(ts.isUnionTypeNode(a.type) ? a.type.types : [a.type], b.type.types);
    const text = added.getText();
    if (
      !literalVariant(text) &&
      !(
        ts.isTypeLiteralNode(added) &&
        added.members.length &&
        added.members.every(
          m =>
            ts.isPropertySignature(m) &&
            simpleName(m.name) &&
            m.type &&
            (literalVariant(m.type.getText()) || /^(number|string|boolean)$/.test(m.type.getText())),
        )
      )
    )
      reject();
    if (/\/[*/]/.test(text)) reject();
    const baseUnionHoleId = '?T_union';
    alloc.constraints[baseUnionHoleId] = { kind: 'TYPE' };
    return role('EXTEND_UNION', { baseUnionHoleId, addedVariantText: text }, slot(baseUnionHoleId) + ' | ' + text);
  }
  if (left.length + 1 === right.length) {
    const m = unchangedPlusOne(left, right);
    if (
      !ts.isPropertySignature(m) ||
      !simpleName(m.name) ||
      !m.type ||
      !/^(?:number|boolean|string|unknown)(?:\[\])?(?:\s*\|\s*(?:null|undefined))?$/.test(m.type.getText())
    )
      reject();
    alloc.added = m.name.text;
    return role('ADD_MEMBER', { newMemberName: alloc.added }, m.getText().replace(/[;,]?$/, ';'));
  }
  const changes = left.filter((m, i) => !right[i] || !same(m, right[i]));
  if (left.length !== right.length || changes.length !== 1) reject();
  const m = changes[0],
    n = right[left.indexOf(m)];
  if (
    ![m, n].every(x => ts.isPropertySignature(x) && simpleName(x.name) && x.type) ||
    !same(m.name, n.name) ||
    ts.getCombinedModifierFlags(m) !== ts.getCombinedModifierFlags(n)
  )
    reject();
  const before = variants(m.type),
    after = variants(n.type);
  const widen = after.filter(v => !before.includes(v));
  if (
    before.some(v => !after.includes(v)) ||
    widen.some(v => !['null', 'undefined'].includes(v)) ||
    (!widen.length && !!m.questionToken === !!n.questionToken)
  )
    reject();
  const propVar = alloc.prop(m.name.text),
    memberTypeHoleId = '?T_member_0';
  alloc.constraints[memberTypeHoleId] = { kind: 'TYPE' };
  return role(
    'UPDATE_MEMBER',
    {
      propVar,
      memberTypeHoleId,
      memberKind: m.type.kind,
      wasOptional: !!m.questionToken,
      requireNonOptional: !m.questionToken && !!n.questionToken,
      forbidUnionNullish: widen.length > 0 && before.every(v => !['null', 'undefined'].includes(v)),
      excludeVariants: widen,
    },
    slot(propVar) + (n.questionToken ? '?' : '') + ': ' + [slot(memberTypeHoleId), ...widen].join(' | '),
  );
}

export function tryExtractTypedObjectConsumerRole({
  preNode: a,
  postNode: b,
  preChecker,
  anchorCanonicalSymKey,
  typeSymVar = '?type_sym_0',
  allocator: alloc,
}) {
  if (
    !ts.isObjectLiteralExpression(a) ||
    !ts.isObjectLiteralExpression(b) ||
    getContextualOrDeclaredTypeSymbol(preChecker, a)?.key !== anchorCanonicalSymKey
  )
    return null;
  const field = unchangedPlusOne(a.properties, b.properties);
  if (!ts.isPropertyAssignment(field) || !simpleName(field.name) || !sentinels.has(field.initializer.getText()))
    reject();
  const propVar = alloc.props.get(field.name.text);
  if (!propVar && field.name.text !== alloc.added) reject();
  return {
    lhsPattern: {
      op: 'OBJECT_LITERAL_PATCH',
      action: 'ENSURE_DEFAULT_PROP',
      typeSymVar,
      ...(propVar ? { propVar } : { literalPropName: field.name.text }),
    },
    rhsTemplate: raw((propVar ? slot(propVar) : field.name.text) + ': ' + field.initializer.getText()),
  };
}

function switchRole(a, b, p) {
  if (!ts.isSwitchStatement(b) || p.action !== 'EXTEND_UNION' || !same(a.expression, b.expression)) reject();
  const c = unchangedPlusOne(a.caseBlock.clauses, b.caseBlock.clauses);
  if (
    !ts.isCaseClause(c) ||
    !literalVariant(c.expression.getText()) ||
    c.statements.length !== 1 ||
    !ts.isReturnStatement(c.statements[0]) ||
    !sentinels.has(c.statements[0].expression?.getText())
  )
    reject();
  const variant = c.expression.getText();
  const discriminant = ts.isPropertyAccessExpression(a.expression) ? a.expression.name.text : null;
  if (discriminant ? !p.addedVariantText.includes(variant) : p.addedVariantText !== variant) reject();
  return {
    lhsPattern: { op: 'SWITCH_PATCH', typeSymVar: p.typeSymVar, discriminant, variant },
    rhsTemplate: raw('case ' + variant + ': return ' + c.statements[0].expression.getText() + ';'),
  };
}

export function extractMultiFileOperator({
  preProgram,
  postProgram,
  operatorIdPrefix = 'op_ascension_multifile',
}) {
  const pre = preProgram.getTypeChecker(),
    post = postProgram.getTypeChecker(),
    hunks = [];
  const sources = program => program.getSourceFiles().filter(f => !f.isDeclarationFile);
  const wiring = detectWiring(preProgram, postProgram, getCanonicalSymbol);
  if (wiring) return compileWiring(wiring, pre, post, operatorIdPrefix);
  if (sources(preProgram).length !== sources(postProgram).length) reject();
  for (const sf of sources(preProgram)) {
    const updated = postProgram.getSourceFile(sf.fileName);
    if (!updated || postProgram.getSyntacticDiagnostics(updated).length) reject();
    hunks.push(...extractChangedAstPairs(sf, updated, pre, post));
  }
  const roots = hunks.flatMap(h =>
    [...h.declaredExportSymbols]
      .filter(k => hunks.some(c => c.fileName !== h.fileName && c.referencedExportSymbols.has(k)))
      .map(k => [h, k]),
  );
  const candidates = roots.some(([h]) => h.asyncHeader) ? roots.filter(([h]) => h.asyncHeader) : roots;
  if (!candidates.length) return sharedOperator(hunks, pre, post, operatorIdPrefix);
  const duplicates = new Set();
  if (candidates.length > 1) {
    const [head, sym] = candidates[0],
      owner = returnOwner(head.preNode);
    if (!owner) reject();
    const fingerprint = h => {
      const alloc = allocator();
      const fields = compilePair(h, pre, post, sym, alloc, 'prov');
      return canonicalJson([fields, alloc.constraints, h.typeDelta]);
    };
    const schema = fingerprint(head);
    for (const [h, k] of candidates.slice(1)) {
      if (k !== sym || returnOwner(h.preNode) !== owner || fingerprint(h) !== schema) reject();
      duplicates.add(h);
    }
  }
  const [root, key] = candidates[0],
    typeMode = isType(root.preNode);
  const alloc = allocator(),
    id = typeMode ? '?type_sym_0' : '?sym_0';
  alloc.constraints[id] = { kind: 'SYMBOL', crossFileExported: true };
  let first;
  if (typeMode) first = tryExtractTypeProviderRole({ ...root, preChecker: pre, allocator: alloc })?.role;
  else if (root.asyncHeader)
    first = {
      ...provider,
      lhsPattern: { op: 'ASYNC_HEADER', symVar: id },
      rhsTemplate: raw(''),
      ...(root.typeDelta ? { asyncDelta: root.typeDelta } : {}),
    };
  else {
    const fields = compilePair(root, pre, post, key, alloc, 'prov');
    first = { ...provider, ...fields, bindExport: id };
    if (root.typeDelta && returnOwner(root.preNode)) first.returnDelta = root.typeDelta;
    else if (fields.lhsPattern.op === 'HOLE') first.parentKind = root.preNode.parent.kind;
  }
  if (!first) reject();
  const roles = [first],
    seen = new Set();
  // One representative per alpha-equivalent consumer schema. Local numbering
  // starts at zero for each independent match. Only provider bindings escape.
  const reachable = new Set([key]);
  if (root.asyncHeader)
    for (const k of reachable)
      for (const h of hunks) {
        if (h.enclosingEffect && h.referencedExportSymbols.has(k))
          for (const s of h.declaredExportSymbols) reachable.add(s);
      }
  for (const h of hunks) {
    if (h === root || duplicates.has(h)) continue;
    if (!h.referencedExportSymbols.has(key)) {
      if (root.asyncHeader && [...h.referencedExportSymbols].some(k => reachable.has(k))) continue;
      reject();
    }
    let fields;
    if (typeMode) {
      fields = tryExtractTypedObjectConsumerRole({
        ...h,
        preChecker: pre,
        anchorCanonicalSymKey: key,
        typeSymVar: id,
        allocator: alloc,
      });
      if (ts.isSwitchStatement(h.preNode)) fields = switchRole(h.preNode, h.postNode, first.lhsPattern);
    }
    const start = Object.keys(alloc.constraints);
    const prefix = 'cons' + roles.length;
    fields ??= compilePair(h, pre, post, key, alloc, prefix, typeMode);
    const local = Object.fromEntries(Object.entries(alloc.constraints).filter(([k]) => !start.includes(k)));
    const signature = canonicalJson([fields, local]).replaceAll('_' + prefix + '_', '_local_');
    if (seen.has(signature)) {
      for (const k of Object.keys(local)) if (k.includes('_' + prefix + '_')) delete alloc.constraints[k];
      continue;
    }
    seen.add(signature);
    roles.push({
      roleId: 'role_consumer_star_' + roles.length,
      quantifier: 'ALL_IMPORT_CALLSITES',
      dependsOnRole: { upstreamRole: first.roleId, viaSymbolVar: id },
      ...fields,
    });
  }
  if (roles.length < 2) reject();
  const data = {
    version: 1,
    anchorMode: 'MODIFIED_PROVIDER_STAR',
    ...(root.typeDelta ? { typeDelta: root.typeDelta } : {}),
    roles,
    constraints: alloc.constraints,
    builtinAllowlistUsed: [...alloc.builtins].sort(),
  };
  return { operatorId: operatorIdPrefix + '_' + sha256Hex(data).slice(0, 12), ...data };
}

export async function admitOperatorViaZeroModelReplay({
  preProgram,
  postProgram,
  faultSliceFiles,
  verifyOracle,
  ed25519PrivateKey,
}) {
  const operator = extractMultiFileOperator({ preProgram, postProgram });
  const replay = await matchAndInstantiateMultiFileOperator({
    program: preProgram,
    operator,
    faultSliceFiles,
    verifyOracle,
  });
  if (!replay.matched || replay.filesChanged < 2)
    return { admitted: false, reason: 'ZERO_MODEL_REPLAY_FAILED', operatorId: operator.operatorId };
  const ed25519Signature = sign(null, Buffer.from(canonicalJson(operator)), ed25519PrivateKey).toString('base64');
  return {
    admitted: true,
    operator: { ...operator, ed25519Signature },
    replayedFilesChanged: replay.filesChanged,
    replayedUnifiedDiff: replay.unifiedDiff,
  };
}
// Join only through symbols present at each edited site. An unrelated common
// import in the surrounding files is not a witness.
function sharedOperator(hunks, pre, post, prefix) {
  const changed = new Set(hunks.map(h => h.fileName));
  if (changed.size < 2 || hunks.some(h => h.asyncHeader || h.enclosingEffect)) reject();
  function anchors(h) {
    const result = new Map();
    function record(s, kind) {
      if (!s || changed.has(s.fileName)) return;
      if (s.isBuiltin) {
        if (!['JSON.parse', 'JSON.stringify', 'Array.isArray'].includes(kind)) return;
      } else if (!isExportedSymbol(pre, s) && kind !== 'method') return;
      result.set(s.key, { kind, s });
    }
    const n = h.preNode;
    if (ts.isObjectLiteralExpression(n) || ts.isPropertyAccessExpression(n)) {
      const t = getContextualOrDeclaredTypeSymbol(pre, ts.isObjectLiteralExpression(n) ? n : n.expression);
      if (t) record(t, 'type');
    }
    const inspect = c => {
      if (!ts.isCallExpression(c)) return;
      const s = getCanonicalSymbol(pre, c.expression);
      record(
        s,
        s?.isBuiltin
          ? c.expression.getText()
          : s?.sym.valueDeclaration && ts.isMethodDeclaration(s.sym.valueDeclaration)
            ? 'method'
            : 'call',
      );
    };
    traverse(n, inspect);
    for (const a of h.aliases.values()) inspect(a.call);
    return result;
  }
  const sets = hunks.map(anchors);
  const common = [...sets[0]].filter(([key]) => sets.every(s => s.has(key)));
  if (common.length !== 1) reject();
  const [key, { kind, s }] = common[0],
    typed = kind === 'type';
  const alloc = allocator(),
    roles = [],
    seen = new Set();
  const via = typed ? '?type_sym_0' : '?sym_0';
  alloc.constraints[via] = { kind: 'SYMBOL', anchorKind: kind, ...(s.isBuiltin ? { builtin: kind } : {}) };
  for (const h of hunks) {
    const local = 'peer' + roles.length;
    const fields = compilePair(h, pre, post, key, alloc, local, typed);
    const props = [];
    function visit(p) {
      if (p.op === 'PROP_HOLE') props.push(p.id);
      p.children?.forEach(visit);
    }
    visit(fields.lhsPattern);
    if (typed && (props.length !== 1 || props[0] !== '?prop_0')) reject();
    const keys = Object.keys(alloc.constraints).filter(k => k.includes('_' + local + '_'));
    const signature = canonicalJson([fields, keys.map(k => alloc.constraints[k])]).replaceAll(
      '_' + local + '_',
      '_peer_',
    );
    if (seen.has(signature)) {
      for (const k of keys) delete alloc.constraints[k];
      continue;
    }
    seen.add(signature);
    roles.push({
      roleId: 'role_sibling_' + roles.length,
      quantifier: 'ALL_IMPORT_CALLSITES',
      viaSymbolVar: via,
      ...fields,
    });
  }
  if (roles.length > 2) reject();
  const data = {
    version: 1,
    anchorMode: 'UNCHANGED_SHARED_ANCHOR',
    roles,
    constraints: alloc.constraints,
    builtinAllowlistUsed: [...alloc.builtins].sort(),
  };
  return { operatorId: prefix + '_' + sha256Hex(data).slice(0, 12), ...data };
}
function compileWiring({ sites, key, name, typeOnly, template, contract }, pre, post, prefix) {
  const alloc = allocator(),
    seen = new Set();
  const roles = [
    {
      roleId: 'insert',
      quantifier: 'EXACT_ONE',
      lhsPattern: { op: template ? 'INSERT_DECLARATION_IF_ABSENT' : 'IMPORT_EXISTING_EXPORT' },
      rhsTemplate: raw(template ?? ''),
    },
  ];
  if (key)
    alloc.constraints['?sym_0'] = { kind: 'SYMBOL', crossFileExported: true, ...(contract ? { contract } : {}) };
  for (const site of sites) {
    const before = Object.keys(alloc.constraints);
    const fields = typeOnly
      ? {
          lhsPattern: { op: 'NODE', kind: site.preNode.kind, token: site.preNode.getText() },
          rhsTemplate: raw(slot('?new_sym_0')),
        }
      : compilePair(site, pre, post, key ?? null, alloc, 'wire' + roles.length);
    if (!fields.rhsTemplate.template.includes(slot('?new_sym_0')) || fields.lhsPattern.op === 'HOLE') reject();
    // A replacement callee can have the original call shape. Absence of
    // the injected binding is the idempotence guard for the entire group.
    delete fields.rhsGuardPattern;
    const local = Object.keys(alloc.constraints).filter(k => !before.includes(k));
    const signature = canonicalJson([fields, local.map(k => alloc.constraints[k])]).replace(
      /_wire\d+_/g,
      '_wire_',
    );
    if (seen.has(signature)) {
      for (const k of local) delete alloc.constraints[k];
      continue;
    }
    seen.add(signature);
    roles.push({ roleId: 'wire_' + roles.length, quantifier: 'ALL_IMPORT_CALLSITES', ...fields });
  }
  const data = {
    version: 1,
    anchorMode: 'DECLARATION_INSERTION_AND_WIRE',
    wiring: { name, typeOnly, linked: !!key },
    roles,
    constraints: alloc.constraints,
    builtinAllowlistUsed: [...alloc.builtins].sort(),
  };
  return { operatorId: prefix + '_' + sha256Hex(data).slice(0, 12), ...data };
}
