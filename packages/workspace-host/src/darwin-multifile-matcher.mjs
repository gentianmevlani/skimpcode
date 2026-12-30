import ts from 'typescript';
import { relativeImport } from './darwin-wiring.mjs';
import {
  acceptsInput,
  signatureOf,
  annotationEdit,
  boundCall,
  forwardedCall,
  returnOwner,
  singleConstUse,
  unparenthesize,
} from './darwin-normal-form.mjs';
import { createGraphProgram } from './darwin-graph-program.mjs';
import { operatorVariants } from './darwin-generalization.mjs';
import { unifiedDiff } from './module-repairs.mjs';
import {
  getContextualOrDeclaredTypeSymbol,
  hasAsyncModifier,
  typeMembers,
  findEnclosingFunctionLike,
  buildEnclosingAsyncHeaderHunks,
  functionName,
  emitStructural,
  unifiesType,
} from './darwin-structural.mjs';
export {
  getContextualOrDeclaredTypeSymbol,
  hasAsyncModifier,
  findEnclosingFunctionLike,
  buildEnclosingAsyncHeaderHunks,
};

// Programs are immutable snapshots. Reuse only within the same revision.
const indices = new WeakMap();
export function significantChildren(node) {
  const children = [];
  ts.forEachChild(node, child => {
    if (![ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.AsyncKeyword].includes(child.kind)) children.push(child);
  });
  return children;
}
export const unwrapParens = unparenthesize;
export function getCanonicalSymbol(checker, node) {
  let sym = checker.getSymbolAtLocation(node);
  if (!sym) return null;
  if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  const decl = sym.valueDeclaration ?? sym.declarations?.[0];
  if (!decl) return null;
  const sf = decl.getSourceFile();
  const isBuiltin = sf.isDeclarationFile && sf.hasNoDefaultLib;
  const isTypeSpace =
    !!(sym.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) && !(sym.flags & ts.SymbolFlags.Value);
  return {
    key: sf.fileName + '::' + decl.pos + '::' + sym.getName(),
    sym,
    isBuiltin,
    isTypeSpace,
    fileName: sf.fileName,
  };
}
export function isExportedSymbol(checker, resolved) {
  if (!resolved || resolved.isBuiltin) return false;
  const decl = resolved.sym.valueDeclaration ?? resolved.sym.declarations?.[0];
  if (!decl) return false;
  const source = checker.getSymbolAtLocation(decl.getSourceFile());
  return (
    !!source &&
    checker
      .getExportsOfModule(source)
      .some(s => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s) === resolved.sym)
  );
}
export function forwardedSymbol(checker, symbol) {
  const call = forwardedCall(checker, symbol);
  if (!call) return;
  const target = getCanonicalSymbol(checker, call.expression);
  if (target && target.key !== symbol.key && isExportedSymbol(checker, target)) return target;
}
export function buildWorkspaceSymbolIndex(program) {
  if (indices.has(program)) return indices.get(program);
  const checker = program.getTypeChecker();
  const symbolToImporters = new Map(),
    fileImports = new Map(),
    declarations = new Map();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const imports = new Set();
    function record(sym) {
      if (
        !sym ||
        (sym.isBuiltin && !['parse', 'stringify', 'isArray'].includes(sym.sym.getName())) ||
        sym.fileName === sf.fileName
      )
        return;
      imports.add(sym.key);
      declarations.set(sym.key, sym.fileName);
      if (!symbolToImporters.has(sym.key)) symbolToImporters.set(sym.key, new Set());
      symbolToImporters.get(sym.key).add(sf.fileName);
    }
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt)) {
        const clause = stmt.importClause;
        if (!clause) continue;
        if (clause.name) record(getCanonicalSymbol(checker, clause.name));
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const item of bindings.elements) record(getCanonicalSymbol(checker, item.name));
        if (!bindings || !ts.isNamespaceImport(bindings)) continue;
      } else if (ts.isExportDeclaration(stmt)) {
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const item of stmt.exportClause.elements) record(getCanonicalSymbol(checker, item.name));
          continue;
        }
      } else continue;
      const module = stmt.moduleSpecifier && checker.getSymbolAtLocation(stmt.moduleSpecifier);
      if (module)
        for (const s of checker.getExportsOfModule(module)) {
          const resolved = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
          const decl = resolved.valueDeclaration ?? resolved.declarations?.[0];
          if (decl?.name) record(getCanonicalSymbol(checker, decl.name));
        }
    }
    function contextual(node) {
      if (ts.isObjectLiteralExpression(node)) record(getContextualOrDeclaredTypeSymbol(checker, node));
      if (ts.isPropertyAccessExpression(node) || ts.isSwitchStatement(node))
        record(getContextualOrDeclaredTypeSymbol(checker, node.expression));
      if (ts.isCallExpression(node)) {
        const direct = getCanonicalSymbol(checker, node.expression);
        record(direct);
        record(forwardedSymbol(checker, direct));
      }
      ts.forEachChild(node, contextual);
    }
    contextual(sf);
    fileImports.set(sf.fileName, imports);
  }
  const index = { checker, symbolToImporters, fileImports, declarations };
  indices.set(program, index);
  return index;
}

function satisfies(checker, entry, c, env) {
  if (!c) return true;
  if (
    c.contract &&
    JSON.stringify(signatureOf(checker, entry.symbol?.sym.valueDeclaration)) !== JSON.stringify(c.contract)
  )
    return false;
  if (c.anchorKind) {
    const s = entry.symbol;
    if (!s) return false;
    if (c.builtin) return s.isBuiltin && entry.text === c.builtin;
    if (s.isBuiltin) return false;
    if (c.anchorKind === 'method')
      return !!s.sym.valueDeclaration && ts.isMethodDeclaration(s.sym.valueDeclaration);
    if (!isExportedSymbol(checker, s)) return false;
  }
  if (c.crossFileExported && !isExportedSymbol(checker, entry.symbol)) return false;
  if (c.syntaxKind !== undefined && entry.node.kind !== c.syntaxKind) return false;
  if (!c.typeTrait && !c.relatedPropVar) return true;
  const type = checker.getTypeAtLocation(entry.node);
  const members = type.isUnion() ? type.types : [type];
  const flags = ts.TypeFlags;
  const has = flag => members.some(t => !!(t.flags & flag));
  if (c.relatedPropVar || c.typeTrait === 'OBJECT_WITH_PROP') {
    const prop = env.get(c.relatedPropVar);
    if (prop?.kind !== 'PROP' || !checker.getNonNullableType(type).getProperty(prop.text)) return false;
  }
  switch (c.typeTrait) {
    case undefined:
    case 'OBJECT_WITH_PROP':
      return true;
    case 'NULLABLE':
      return has(flags.Null | flags.Undefined | flags.Any);
    case 'NUMBER_LIKE':
      return has(flags.NumberLike);
    case 'STRING_LIKE':
      return has(flags.StringLike);
    case 'PROMISE_LIKE':
      return !!checker.getPromisedTypeOfPromise(type);
    case 'NON_PROMISE':
      return !checker.getPromisedTypeOfPromise(type);
    case 'MATCHES_TYPE_SYM':
      return (
        !!env.get(c.relatedTypeSymVar)?.canonicalKey &&
        env.get(c.relatedTypeSymVar).canonicalKey === getContextualOrDeclaredTypeSymbol(checker, entry.node)?.key
      );
    default:
      return false;
  }
}

export function unifyAstNode(node, pattern, checker, constraints = {}, baseEnv = new Map()) {
  const env = new Map(baseEnv);
  const checks = [];
  function bind(id, entry) {
    const prior = env.get(id);
    if (
      prior &&
      (prior.kind !== entry.kind ||
        (entry.canonicalKey ? prior.canonicalKey !== entry.canonicalKey : prior.text.trim() !== entry.text.trim()))
    )
      return false;
    // Shadow the provider spelling only inside this match.
    env.set(id, entry);
    checks.push([id, entry]);
    return true;
  }
  function match(n, p) {
    if (!n || !p) return false;
    if (p.kind !== ts.SyntaxKind.ParenthesizedExpression) n = unwrapParens(n);
    const text = () => n.getText(n.getSourceFile());
    if (p.op === 'HOLE') return bind(p.id, { kind: 'EXPR', node: n, text: text() });
    if (p.op === 'PROP_HOLE')
      return (
        (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && bind(p.id, { kind: 'PROP', node: n, text: text() })
      );
    if (p.op === 'SYM_HOLE') {
      if (!(ts.isIdentifier(n) || ts.isPropertyAccessExpression(n))) return false;
      let symbol = getCanonicalSymbol(checker, ts.isPropertyAccessExpression(n) ? n.name : n);
      if (p.forward && env.has(p.id) && symbol?.key !== env.get(p.id).canonicalKey)
        symbol = forwardedSymbol(checker, symbol);
      return (
        !!symbol &&
        bind(p.id, {
          kind: 'SYMBOL',
          symbol,
          node: n,
          text: text(),
          canonicalKey: symbol.key,
          declFile: symbol.fileName,
        })
      );
    }
    if (p.op !== 'NODE') return unifiesType(n, p, env, checker, match, bind);
    if (p.captureCall) {
      const value = n;
      if (ts.isIdentifier(n)) n = boundCall(n, checker);
      if (
        !n ||
        !ts.isCallExpression(n) ||
        !bind(p.captureCall, { kind: 'EXPR', node: value, text: value.getText() })
      )
        return false;
    }
    if (n.kind !== p.kind) return false;
    if (
      p.typeSymVar &&
      (!n.expression ||
        !env.has(p.typeSymVar) ||
        getContextualOrDeclaredTypeSymbol(checker, n.expression)?.key !== env.get(p.typeSymVar).canonicalKey)
    )
      return false;
    if (p.forbidParentAwait) {
      let cur = n;
      while (ts.isParenthesizedExpression(cur.parent)) cur = cur.parent;
      if (ts.isAwaitExpression(cur.parent)) return false;
    }
    if (p.token !== undefined && (ts.isBinaryExpression(n) ? n.operatorToken.getText() : text()) !== p.token)
      return false;
    if (p.operator !== undefined && n.operator !== p.operator) return false;
    if (!p.children) return true;
    if (ts.isCallExpression(n) && p.children.length === 2 && p.children[1].op === 'ARGS_REST') {
      if (n.questionDotToken || n.typeArguments?.length) return false;
      return (
        match(n.expression, p.children[0]) &&
        bind(p.children[1].id, {
          kind: 'ARGS',
          node: n,
          text: n.getSourceFile().text.slice(n.arguments.pos, n.arguments.end),
        })
      );
    }
    const kids = significantChildren(n);
    return kids.length === p.children.length && kids.every((k, i) => match(k, p.children[i]));
  }
  if (!match(node, pattern)) return null;
  for (const [id, entry] of checks) if (!satisfies(checker, entry, constraints[id], env)) return null;
  return env;
}

export function renderRhsTemplate(rhs, env, aliases = new Map()) {
  function source(id) {
    const value = aliases.get(id) ?? env.get(id)?.text;
    if (typeof value !== 'string') throw Error('UNBOUND_TEMPLATE_SLOT');
    return value;
  }
  if (['HOLE', 'ARGS_REST', 'SYM_HOLE', 'PROP_HOLE'].includes(rhs.op)) return source(rhs.id);
  if (rhs.op !== 'RAW_TEMPLATE') throw Error('INVALID_TEMPLATE');
  return rhs.template.replace(/\{\{(\?[\w]+)\}\}/g, (_, id) => source(id));
}

export function applyFileHunks(originalText, hunks) {
  let patchedText = originalText,
    limit = Infinity;
  const accepted = [],
    seen = new Set();
  for (const h of [...hunks].sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (
      !Number.isInteger(h.start) ||
      !Number.isInteger(h.end) ||
      h.start < 0 ||
      h.end > originalText.length ||
      h.start > h.end ||
      typeof h.replacement !== 'string'
    )
      throw Error('INVALID_HUNK');
    const id = JSON.stringify([h.start, h.end, h.replacement]);
    if (seen.has(id)) continue;
    seen.add(id);
    if (h.end > limit) continue;
    limit = h.start;
    patchedText = patchedText.slice(0, h.start) + h.replacement + patchedText.slice(h.end);
    accepted.push(h);
  }
  return { patchedText, appliedHunks: accepted.reverse() };
}

function enclosingSymbol(checker, node) {
  for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name && ts.isIdentifier(n.name)) {
      const symbol = getCanonicalSymbol(checker, n.name);
      if (isExportedSymbol(checker, symbol)) return [n.name, symbol];
    }
  }
}

export function emitSurgicalRoleHunks(sf, n, role, env, aliases) {
  if (role.insertBefore) {
    if (!ts.isBlock(n.parent)) return [];
    const at = n.getStart(),
      prev = n.parent.statements[n.parent.statements.indexOf(n) - 1];
    if (prev && unifyAstNode(prev, role.rhsGuardPattern, null)) return [];
    return [
      {
        fileName: sf.fileName,
        roleId: role.roleId,
        start: at,
        end: at,
        replacement: renderRhsTemplate(role.rhsTemplate, env, aliases) + '\n',
      },
    ];
  }
  return emitStructural(sf, n, role, env, renderRhsTemplate(role.rhsTemplate, env, aliases));
}

function matchesIn(sf, role, checker, constraints, shared) {
  const matches = [];
  const leaves = new Map();
  function scan(n) {
    if (ts.isParenthesizedExpression(n)) {
      scan(n.expression);
      return;
    }
    if (role.parentKind !== undefined && n.parent?.kind !== role.parentKind) {
      ts.forEachChild(n, scan);
      return;
    }
    const pat = role.lhsPattern;
    const owner = role.returnDelta && returnOwner(n);
    if (
      (role.asyncDelta && !acceptsInput(checker, n, role.asyncDelta)) ||
      (role.returnDelta && (!owner || !acceptsInput(checker, owner, role.returnDelta))) ||
      (pat.captureCall && ts.isCallExpression(n) && singleConstUse(n, checker))
    ) {
      ts.forEachChild(n, scan);
      return;
    }
    const patterns =
      pat.op === 'INTERFACE_PATCH' && pat.action === 'UPDATE_MEMBER'
        ? Array.from(typeMembers(n) ?? [], member => ({ ...pat, member }))
        : [pat];
    for (const p of patterns) {
      let initial = shared;
      if (role.viaSymbolVar === '?type_sym_0') {
        if (n.kind !== p.kind) continue;
        const symbol = getContextualOrDeclaredTypeSymbol(
          checker,
          ts.isObjectLiteralExpression(n) ? n : n.expression,
        );
        const previous = shared.get(role.viaSymbolVar);
        if (!isExportedSymbol(checker, symbol) || (previous && previous.canonicalKey !== symbol.key)) continue;
        initial = new Map(shared);
        initial.set(role.viaSymbolVar, {
          kind: 'SYMBOL',
          symbol,
          declFile: symbol.fileName,
          canonicalKey: symbol.key,
        });
      }
      const env = unifyAstNode(n, p, checker, constraints, initial);
      if (!env) continue;
      const anchor = role.bindExport && enclosingSymbol(checker, n);
      if (role.bindExport && !anchor) continue;
      if (anchor) {
        const [id, symbol] = anchor;
        env.set(role.bindExport, {
          kind: 'SYMBOL',
          text: id.text,
          canonicalKey: symbol.key,
          declFile: symbol.fileName,
          symbol,
          node: id,
        });
      }
      const fixed =
        role.rhsGuardPattern &&
        [n, n.parent, ts.isParenthesizedExpression(n.parent ?? {}) && n.parent.parent].some(
          parent => parent && unifyAstNode(parent, role.rhsGuardPattern, checker, {}, env),
        );
      if (!fixed) {
        const hunks = emitSurgicalRoleHunks(sf, n, role, env).filter(
          h => h.replacement !== sf.text.slice(h.start, h.end),
        );
        if (hunks.length) {
          if (owner) {
            if (!leaves.has(owner)) {
              const header = annotationEdit(owner, role.returnDelta, role.roleId);
              const group = { env, hunks: header ? [header] : [], node: n };
              leaves.set(owner, group);
              matches.push(group);
            }
            leaves.get(owner).hunks.push(...hunks);
          } else matches.push({ env, hunks, node: n });
        }
      }
    }
    ts.forEachChild(n, scan);
  }
  scan(sf);
  return matches;
}

export function* coordinatedCandidates(params) {
  for (const operator of operatorVariants(params.operator)) yield* concreteCandidates({ ...params, operator });
}

function* concreteCandidates({
  program,
  operator,
  faultSliceFiles,
  insertionFile,
  metrics = {},
  maxTransitiveAsyncHops = 4,
}) {
  const index = buildWorkspaceSymbolIndex(program);
  const { checker, symbolToImporters, fileImports, declarations } = index;
  if (operator.anchorMode === 'DECLARATION_INSERTION_AND_WIRE') {
    yield* wiringCandidates(index, program, operator, faultSliceFiles, insertionFile, metrics);
    return;
  }
  if (operator.anchorMode === 'UNCHANGED_SHARED_ANCHOR') {
    yield* siblingCandidates(index, program, operator, faultSliceFiles, metrics);
    return;
  }
  const root = operator.roles.find(r => r.quantifier === 'EXACT_ONE' && !r.dependsOnRole);
  if (!root) throw Error('MISSING_PROVIDER');
  const slice = new Set(faultSliceFiles ?? fileImports.keys());
  if (faultSliceFiles)
    for (const file of faultSliceFiles)
      for (const key of fileImports.get(file) ?? []) slice.add(declarations.get(key));
  metrics.providerFiles = slice.size;
  metrics.consumerScans ??= 0;
  for (const file of slice) {
    const sf = program.getSourceFile(file);
    if (!sf || sf.isDeclarationFile) continue;
    for (const match of matchesIn(sf, root, checker, operator.constraints, new Map())) {
      const shared = new Map(
        [...match.env].filter(
          ([id, e]) => e.kind === 'PROP' || (e.kind === 'SYMBOL' && operator.constraints?.[id]?.crossFileExported),
        ),
      );
      const group = [...match.hunks];
      let valid = true;
      for (const role of operator.roles.filter(r => r.dependsOnRole)) {
        const via = shared.get(role.dependsOnRole.viaSymbolVar);
        if (!via) {
          valid = false;
          break;
        }
        let matched = 0;
        const queue = [{ ...via, hop: 0 }],
          expanded = new Set();
        for (const anchor of queue) {
          if (expanded.has(anchor.canonicalKey)) continue;
          expanded.add(anchor.canonicalKey);
          const local = new Map(shared);
          local.set(role.dependsOnRole.viaSymbolVar, anchor);
          const files = new Set(symbolToImporters.get(anchor.canonicalKey) ?? []);
          if (role.transitiveAsync) files.add(anchor.declFile);
          for (const importer of files) {
            metrics.consumerScans++;
            const source = program.getSourceFile(importer);
            const hits = matchesIn(source, role, checker, operator.constraints, local);
            for (const hit of hits) {
              if (role.enclosingEffect === 'ENSURE_ENCLOSING_ASYNC') {
                const fn = findEnclosingFunctionLike(hit.node);
                if (!fn || hit.node.getStart() < fn.body?.getStart()) {
                  valid = false;
                  continue;
                }
                if (!hasAsyncModifier(fn)) {
                  const headers = buildEnclosingAsyncHeaderHunks(fn, source);
                  if (!headers.length) {
                    valid = false;
                    continue;
                  }
                  group.push(...headers);
                  const id = functionName(fn);
                  const symbol = id && getCanonicalSymbol(checker, id);
                  if (role.transitiveAsync && symbol && anchor.hop < maxTransitiveAsyncHops)
                    queue.push({
                      kind: 'SYMBOL',
                      node: id,
                      text: id.getText(),
                      symbol,
                      canonicalKey: symbol.key,
                      declFile: symbol.fileName,
                      hop: anchor.hop + 1,
                    });
                }
              }
              matched++;
              group.push(...hit.hunks);
            }
          }
        }
        if (!matched || (role.quantifier === 'EXACT_ONE' && matched !== 1)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      const files = new Map();
      for (const h of group) {
        if (!files.has(h.fileName)) files.set(h.fileName, []);
        files.get(h.fileName).push(h);
      }
      const accepted = [...files].flatMap(
        ([p, h]) => applyFileHunks(program.getSourceFile(p).text, h).appliedHunks,
      );
      if (match.hunks.every(h => accepted.includes(h))) yield accepted;
    }
  }
}

// Restart both tiers after each successful deletion. A formerly necessary
// edit can become unnecessary after another deletion. Never treat timeouts
// or missing evidence as a negative witness.
export async function minimizeVerified(hunks, verify, pathOf = h => h.fileName) {
  let initial = await verify(hunks);
  if (initial.verdict !== 'PASS') return null;
  let kept = hunks;
  while (kept.length) {
    const paths = [...new Set(kept.map(pathOf))];
    const drops = paths.map(p => kept.filter(h => pathOf(h) === p));
    for (const file of [...drops]) if (file.length > 1) for (const h of file) drops.push([h]);
    let pruned = false;
    const ablations = [];
    for (const remove of drops) {
      const trial = kept.filter(h => !remove.includes(h));
      const check = await verify(trial);
      if (check.verdict === 'PASS') {
        kept = trial;
        initial = check;
        pruned = true;
        break;
      }
      if (check.verdict !== 'FAIL') return null;
      ablations.push({ file: pathOf(remove[0]), count: remove.length, evidence: check.evidence });
    }
    if (!pruned) return { hunks: kept, ablations, evidence: initial.evidence };
  }
  return null;
}

// Re-check the actual retained edit, including annotations, after minimization.
// This is deliberately outside the warm enumeration path.
function preservesDelta(program, operator, hunks, patchedFiles) {
  const root = operator.roles.find(r => !r.dependsOnRole);
  const delta = root.returnDelta ?? root.asyncDelta;
  if (!delta) return true;
  const first = hunks.find(h => h.roleId === root.roleId);
  if (!first) return false;
  const sources = new Map(
    program
      .getSourceFiles()
      .filter(sf => !sf.hasNoDefaultLib)
      .map(sf => [sf.fileName, patchedFiles.get(sf.fileName) ?? sf.text]),
  );
  const after = createGraphProgram(sources);
  const sf = after.getSourceFile(first.fileName);
  if (after.getSyntacticDiagnostics(sf).length) return false;
  const checker = after.getTypeChecker();
  const offset =
    first.start +
    hunks
      .filter(h => h.fileName === first.fileName && h.start < first.start)
      .reduce((sum, h) => sum + h.replacement.length - h.end + h.start, 0);
  const owner = n => {
    if (offset < n.getStart() || offset >= n.end) return;
    if (acceptsInput(checker, n, { ...delta, before: delta.after })) return n;
    return ts.forEachChild(n, owner);
  };
  const fn = owner(sf);
  if (!fn) return false;
  const diagnostic = d =>
    d.start >= fn.getStart() && d.start < fn.end && [2322, 2355, 2366, 2705, 1064].includes(d.code);
  return !after.getSemanticDiagnostics(sf).some(diagnostic);
}

export async function matchAndInstantiateMultiFileOperator(params) {
  const { program, operator, verifyOracle } = params;
  const metrics = { oracleCalls: 0 };
  const materialize = hunks => {
    const map = new Map();
    for (const p of new Set(hunks.map(h => h.fileName))) {
      const source = program.getSourceFile(p).text;
      const result = applyFileHunks(
        source,
        hunks.filter(h => h.fileName === p),
      );
      if (source !== result.patchedText) map.set(p, result.patchedText);
    }
    return map;
  };
  let candidates = 0;
  for (const hunks of coordinatedCandidates({ ...params, metrics })) {
    if (++candidates > 32 || hunks.length > 64) break;
    const verified = await minimizeVerified(hunks, async selected => {
      if (++metrics.oracleCalls > 256) return { verdict: 'UNKNOWN' };
      const response = await verifyOracle(materialize(selected), selected);
      if (response?.verdict) return response;
      return { verdict: response?.ok === true ? 'PASS' : response?.ok === false ? 'FAIL' : 'UNKNOWN' };
    });
    if (!verified || !verified.hunks.some(h => h.roleId === hunks[0].roleId)) continue;
    if (operator.anchorMode === 'DECLARATION_INSERTION_AND_WIRE') {
      const wired = verified.hunks.filter(h => h.roleId.startsWith('wire_'));
      if (
        !wired.length ||
        wired.some(w => !verified.hunks.some(h => h.roleId === 'import_binding' && h.fileName === w.fileName))
      )
        continue;
    }
    const patchedFiles = materialize(verified.hunks);
    if ((operator.roles.length > 1 || operator.anchorMode === 'UNCHANGED_SHARED_ANCHOR') && patchedFiles.size < 2)
      continue;
    if (
      operator.anchorMode === 'UNCHANGED_SHARED_ANCHOR' &&
      operator.roles.some(r => !verified.hunks.some(h => h.roleId === r.roleId))
    )
      continue;
    if (!preservesDelta(program, operator, verified.hunks, patchedFiles)) continue;
    return {
      matched: true,
      operatorId: operator.operatorId,
      filesChanged: patchedFiles.size,
      patchedFiles,
      metrics,
      ...verified,
      unifiedDiff: [...patchedFiles]
        .map(([path, after]) => unifiedDiff({ path, before: program.getSourceFile(path).text, after }))
        .join(''),
    };
  }
  return { matched: false, operatorId: operator.operatorId, metrics };
}
function* siblingCandidates(index, program, operator, slice, metrics) {
  const { checker, symbolToImporters, fileImports } = index;
  const { roles, constraints } = operator;
  const seen = new Set();
  metrics.consumerScans = 0;
  for (const file of slice ?? fileImports.keys()) {
    const sf = program.getSourceFile(file);
    if (!sf || sf.isDeclarationFile) continue;
    for (const role of roles)
      for (const seed of matchesIn(sf, role, checker, constraints, new Map())) {
        const via = role.viaSymbolVar,
          anchor = seed.env.get(via);
        if (!anchor || anchor.declFile === file) continue;
        const prop = seed.env.get('?prop_0');
        const id = JSON.stringify([anchor.canonicalKey, prop?.text]);
        if (seen.has(id)) continue;
        seen.add(id);
        const shared = new Map([[via, anchor]]);
        if (prop && via === '?type_sym_0') shared.set('?prop_0', prop);
        const files = new Map(),
          hits = new Set();
        for (const path of symbolToImporters.get(anchor.canonicalKey) ?? []) {
          if (path === anchor.declFile) continue;
          metrics.consumerScans++;
          const source = program.getSourceFile(path);
          const all = [];
          for (const peer of roles)
            for (const hit of matchesIn(source, peer, checker, constraints, shared)) {
              all.push(...hit.hunks);
            }
          if (all.length) {
            const accepted = applyFileHunks(source.text, all).appliedHunks;
            for (const h of accepted) hits.add(h.roleId);
            files.set(path, accepted);
          }
        }
        if (files.has(file) && files.size >= 2 && hits.size === roles.length) yield [...files.values()].flat();
      }
  }
}
// Resolve the destination from a bound export, a unique common dependency,
// or an explicit fault-localized module. Never guess across pairs of files.
function* wiringCandidates(index, program, operator, faultSliceFiles, insertionFile, metrics) {
  const { checker, fileImports, symbolToImporters, declarations } = index;
  const { name, typeOnly, linked } = operator.wiring;
  const [insert, ...roles] = operator.roles;
  const add = insert.lhsPattern.op === 'INSERT_DECLARATION_IF_ABSENT';
  const slice = new Set(faultSliceFiles ?? fileImports.keys());
  const occupied = sf => {
    function visit(n) {
      return (ts.isIdentifier(n) && n.text === name) || ts.forEachChild(n, visit);
    }
    return !!visit(sf);
  };
  const seeds = new Map();
  metrics.consumerScans = 0;
  function scan(path, env) {
    const sf = program.getSourceFile(path);
    if (!sf || sf.isDeclarationFile || occupied(sf)) return [];
    metrics.consumerScans++;
    return roles.flatMap(role => matchesIn(sf, role, checker, operator.constraints, env));
  }
  const initial = new Map([['?new_sym_0', { kind: 'SYMBOL', text: name }]]);
  for (const path of slice)
    for (const hit of scan(path, initial)) {
      const anchor = hit.env.get('?sym_0');
      if (linked && (!anchor || anchor.declFile === path)) continue;
      const key = anchor?.canonicalKey ?? 'local';
      if (!seeds.has(key)) seeds.set(key, { anchor, hits: new Map() });
      const hits = seeds.get(key).hits;
      if (!hits.has(path)) hits.set(path, []);
      hits.get(path).push(hit);
    }
  for (const { anchor, hits } of seeds.values()) {
    const env = new Map(initial);
    let provider = anchor?.declFile ?? insertionFile;
    if (anchor) {
      env.set('?sym_0', { ...anchor, text: anchor.symbol.sym.name });
      for (const path of symbolToImporters.get(anchor.canonicalKey) ?? []) {
        if (hits.has(path)) continue;
        const extra = scan(path, env);
        if (extra.length) hits.set(path, extra);
      }
    } else if (!provider) {
      let common;
      for (const file of hits.keys()) {
        const deps = new Set(
          [...(fileImports.get(file) ?? [])]
            .map(k => declarations.get(k))
            .filter(p => !hits.has(p) && !program.getSourceFile(p)?.isDeclarationFile),
        );
        common = common ? [...common].filter(p => deps.has(p)) : [...deps];
      }
      if (common?.length === 1) provider = common[0];
      else if (faultSliceFiles) {
        const remaining = [...slice].filter(p => !hits.has(p));
        if (remaining.length === 1) provider = remaining[0];
      }
    }
    const sf = provider && program.getSourceFile(provider);
    if (!sf || sf.isDeclarationFile || hits.has(provider) || (insertionFile && provider !== insertionFile))
      continue;
    const hunks = [];
    if (add) {
      if (occupied(sf)) continue;
      const text = renderRhsTemplate(insert.rhsTemplate, env);
      hunks.push({
        fileName: provider,
        roleId: insert.roleId,
        start: sf.end,
        end: sf.end,
        replacement: '\n' + text + '\n',
      });
    } else {
      const sym = checker.getSymbolAtLocation(sf);
      if (!sym || !checker.getExportsOfModule(sym).some(s => s.name === name) || hits.size < 2) continue;
    }
    for (const [path, matches] of hits) {
      const source = program.getSourceFile(path);
      const existing = source.statements.find(
        n =>
          ts.isImportDeclaration(n) && checker.getSymbolAtLocation(n.moduleSpecifier)?.declarations?.includes(sf),
      );
      const spec = relativeImport(path, provider, name, typeOnly, existing?.moduleSpecifier.text);
      if (!spec) continue;
      const lastImport = source.statements.filter(ts.isImportDeclaration).at(-1);
      const start =
        lastImport?.end ??
        source.statements
          .find(n => !(ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression)))
          ?.getStart();
      if (start === undefined) continue;
      // A complete expression rewrite takes priority over edits to calls
      // inside it. Never silently substitute the inner call for the outer edit.
      const spans = matches.flatMap(h => h.hunks).sort((a, b) => a.start - b.start || b.end - a.end);
      const edits = [];
      for (const h of spans) if (!edits.length || h.start >= edits.at(-1).end) edits.push(h);
      if (!edits.length) continue;
      hunks.push(
        {
          fileName: path,
          roleId: 'import_binding',
          start,
          end: start,
          replacement: lastImport ? '\n' + spec.trimEnd() : spec,
        },
        ...edits,
      );
    }
    if (roles.every(r => hunks.some(h => h.roleId === r.roleId))) yield hunks;
  }
}
