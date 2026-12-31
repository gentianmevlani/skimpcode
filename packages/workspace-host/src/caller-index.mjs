// This index belongs to one worker's language service. Syntax survives unrelated
// edits. Symbol identity (including the target of a re-export) belongs to a Program.
const limit = 50;
const identifier = /^[A-Za-z_$][\w$]{0,127}$/;
const unverified = (code, reason) => ({ status: 'UNVERIFIED', code, reason });

function position(sf, path, name) {
  const { line, character } = sf.getLineAndCharacterOfPosition(name.getStart(sf));
  return { path, line: line + 1, column: character + 1 };
}

function enclosingName(ts, name) {
  for (let node = name.parent; node; node = node.parent) {
    if (!ts.isFunctionLike(node)) continue;
    const owner = ts.getNameOfDeclaration(node);
    return owner && ts.isIdentifier(owner) && identifier.test(owner.text) ? owner.text : null;
  }
  return null;
}

function scan(ts, sf) {
  const implementedFunctions = new Map();
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && ts.isIdentifier(statement.name) && statement.body) {
      implementedFunctions.set(statement.name.text, (implementedFunctions.get(statement.name.text) ?? 0) + 1);
    }
  }
  const overloads = new Map();
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && ts.isIdentifier(statement.name) && !statement.body &&
        implementedFunctions.get(statement.name.text) === 1) {
      const list = overloads.get(statement.name.text) ?? [];
      list.push(statement.name);
      overloads.set(statement.name.text, list);
    }
  }
  const declarations = [];
  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement)) {
      const list = statement.declarationList;
      for (const node of list.declarations) {
        if (!ts.isIdentifier(node.name)) continue;
        const value = node.initializer && ts.skipOuterExpressions(node.initializer);
        const supported = Boolean(list.flags & ts.NodeFlags.Const) && value &&
          (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
        declarations.push({ node, supported, self: supported && value.name });
      }
    } else if (statement.name && ts.isIdentifier(statement.name) && !ts.isImportEqualsDeclaration(statement)) {
      if (ts.isFunctionDeclaration(statement) && !statement.body && overloads.has(statement.name.text)) continue;
      const supported = ts.isFunctionDeclaration(statement) && !!statement.body;
      declarations.push({ node: statement, supported, extraNames: supported ? overloads.get(statement.name.text) ?? null : null });
    }
  }
  const sites = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = ts.skipOuterExpressions(node.expression);
      if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) sites.push(callee);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { declarations, sites };
}

function resolve(ts, checker, name) {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
  if (!checker.getTypeOnlyAliasDeclaration(symbol)) return checker.getAliasedSymbol(symbol);
}

// The checker can give a copied object typed `typeof ns` the very same member
// symbols as a namespace import. Require a module binding at every qualifier.
function directName(ts, checker, callee) {
  if (ts.isIdentifier(callee)) return callee;
  let part = callee.expression;
  for (;;) {
    while (ts.isParenthesizedExpression(part) || ts.isNonNullExpression(part)) part = part.expression;
    const name = ts.isPropertyAccessExpression(part) ? part.name : part;
    if (!ts.isIdentifier(name) || !(resolve(ts, checker, name)?.flags & ts.SymbolFlags.Module)) return;
    if (ts.isIdentifier(part)) return callee.name;
    part = part.expression;
  }
}

export function createCallerIndex(ts, source) {
  const syntax = new WeakMap();
  const indexes = new WeakMap();

  // Build this separately and lazily. An ordinary callers query should never
  // pay for resolving every identifier in a large project.
  function referenceIndex(checker, files, symbols) {
    const references = new Map();
    for (const { sf, path, safe } of files) {
      const test = /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[cm]?tsx?$/i.test(path);
      function visit(node) {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isJsxClosingElement(node)) return;
        if (ts.isIdentifier(node)) {
          const target = ts.isShorthandPropertyAssignment(node.parent)
            ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
          const symbol = target?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(target) : target;
          const entry = symbols.get(symbol);
          if (!entry || entry.name === node || entry.self === node || entry.extraNames?.has(node)) return;
          if (!references.has(entry)) references.set(entry, {});
          const group = references.get(entry);
          for (const mode of test ? ['references', 'affected-tests'] : ['references']) {
            const acc = group[mode] ??= { calls: [], total: 0, files: 0, safe: true };
            if (!safe) acc.safe = false;
            if (acc.last !== path) acc.files++;
            acc.last = path;
            if (++acc.total <= limit)
              acc.calls.push({ ...position(sf, path, node), caller: enclosingName(ts, node) });
          }
        } else ts.forEachChild(node, visit);
      }
      visit(sf);
    }
    return references;
  }

  function build(program) {
    const checker = program.getTypeChecker();
    const files = [];
    const byName = new Map();
    const bySymbol = new Map();
    const symbols = new Map();
    for (const sf of program.getSourceFiles()) {
      if (sf.isDeclarationFile || sf.checkJsDirective?.enabled === false ||
          !/\.(?:tsx?|mts|cts)$/i.test(sf.fileName) || program.isSourceFileFromExternalLibrary(sf)) continue;
      let file = syntax.get(sf);
      if (!file) {
        const local = source(sf.fileName);
        if (!local) continue;
        file = { ...local, sf, ...scan(ts, sf) };
        syntax.set(sf, file);
      }
      files.push(file);
      for (const { node, supported, self, extraNames } of file.declarations) {
        const key = node.name.text;
        if (!byName.has(key)) byName.set(key, []);
        const entry = { path: file.path, safe: file.safe, name: node.name, self, extraNames: extraNames ? new Set(extraNames) : null };
        byName.get(key).push(entry);
        const symbol = checker.getSymbolAtLocation(node.name);
        const overloaded = Boolean(
          supported &&
          symbol?.declarations?.length > 1 &&
          symbol.declarations.includes(node) &&
          symbol.declarations.every((d) => ts.isFunctionDeclaration(d) && d.getSourceFile() === sf && (d === node || !d.body)),
        );
        const validDecls = symbol?.declarations?.length === 1 ? symbol.declarations[0] === node : overloaded;
        if (!validDecls) continue;
        entry.declaration = position(sf, file.path, node.name);
        symbols.set(symbol, entry);
        if (!supported || (!overloaded && symbol.valueDeclaration !== node)) continue;
        entry.report = {
          symbol: key, declaration: position(sf, file.path, node.name), calls: [], total: 0, files: 0,
        };
        bySymbol.set(symbol, entry);
        if (self) {
          const inner = checker.getSymbolAtLocation(self);
          if (inner) {
            bySymbol.set(inner, entry);
            symbols.set(inner, entry);
          }
        }
      }
    }
    // Visit in output order so the cost of retaining results stays bounded.
    files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    for (const { path, sf, sites, safe } of files) {
      for (const site of sites) {
        const name = directName(ts, checker, site);
        const entry = name && bySymbol.get(resolve(ts, checker, name));
        if (!entry) continue;
        const { report } = entry;
        if (!safe) entry.unsafeCalls = true;
        if (entry.lastPath !== path) report.files++;
        entry.lastPath = path;
        report.total++;
        if (report.total <= limit)
          report.calls.push({ ...position(sf, path, name), caller: enclosingName(ts, name) });
      }
    }
    let references;
    return { byName, refs(entry, mode) {
      references ??= referenceIndex(checker, files, symbols);
      return references.get(entry)?.[mode];
    } };
  }

  return (program, { symbol, path, mode = 'callers' }) => {
    if (!program) return unverified('NO_PROGRAM', 'TypeScript could not load this project.');
    if (typeof symbol !== 'string' || !identifier.test(symbol))
      return unverified('UNSUPPORTED_SYMBOL', 'Choose a named top-level TypeScript function.');
    const indexed = indexes.has(program);
    if (!indexed) indexes.set(program, build(program));
    const index = indexes.get(program);
    const candidates = (index.byName.get(symbol) ?? []).filter(entry => path === null || entry.path === path);
    if (!candidates.length) return unverified('SYMBOL_NOT_FOUND', 'No matching declaration in the checked project.');
    if (candidates.length !== 1) return unverified('AMBIGUOUS_SYMBOL', 'Choose a unique declaration by file and name.');
    const [entry] = candidates;
    const { safe, report, declaration } = entry;
    if (!safe || (mode === 'callers' && entry.unsafeCalls))
      return unverified('UNSAFE_PATH', 'A result contains an unsupported source path.');
    if (declaration && mode !== 'callers') {
      const group = mode === 'definition' ? null : index.refs(entry, mode);
      if (group?.safe === false) return unverified('UNSAFE_PATH', 'A result contains an unsupported source path.');
      const { calls = [], total = 0, files = 0 } = group ?? {};
      return { status: 'CALLERS', report: { mode, symbol, declaration, calls, total, files, truncated: total > limit, indexed } };
    }
    if (!report) return unverified('UNSUPPORTED_SYMBOL', 'Choose a top-level function or function-valued const.');
    return { status: 'CALLERS', report: { ...report, truncated: report.total > limit, indexed } };
  };
}
