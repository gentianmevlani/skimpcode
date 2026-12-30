// Import edges and rewrite sites are derived from syntax, never supplied by
// the teacher. Match both endpoints under one substitution before emitting text.
import ts from 'typescript';
import { isDeepStrictEqual } from 'node:util';
import { createGraphProgram, parse, suffix } from './darwin-graph-program.mjs';
import { singleResult } from './darwin-normal-form.mjs';
import { extractMultiFileOperator } from './ascension-anti-unify.mjs';
import {
  coordinatedCandidates,
  forwardedSymbol,
  getCanonicalSymbol,
  isExportedSymbol,
} from './darwin-multifile-matcher.mjs';
export { createGraphProgram };

const invalid = () => {
  throw Error('UNBOUND_OR_UNSAFE_EDIT');
};
function find(node, test) {
  const nodes = [];
  function visit(n) {
    if (test(n)) nodes.push(n);
    ts.forEachChild(n, visit);
  }
  visit(node);
  return nodes;
}
function site(unit, node) {
  if (!node || node.getWidth(unit) > 512) invalid();
  const start = node.getStart(unit);
  const { line, character } = unit.getLineAndCharacterOfPosition(start);
  return {
    path: unit.fileName,
    node,
    start,
    end: node.end,
    before: node.getText(unit),
    line: line + 1,
    column: character + 1,
  };
}

function tsGraph({ entry, exportName, sources, program = createGraphProgram(sources) }) {
  const checker = program.getTypeChecker();
  const root = program.getSourceFile(entry);
  const implementation = symbol =>
    symbol?.declarations?.map(d => (ts.isVariableDeclaration(d) ? d.initializer : d)).find(d => d?.body);
  const fn = implementation(
    root && checker.getExportsOfModule(checker.getSymbolAtLocation(root)).find(s => s.getName() === exportName),
  );
  if (!fn?.body) return;
  const edges = [];
  for (const call of find(fn.body, ts.isCallExpression)) {
    if (!ts.isIdentifier(call.expression) && !ts.isPropertyAccessExpression(call.expression)) continue;
    const direct = getCanonicalSymbol(checker, call.expression);
    const symbol =
      direct?.fileName !== entry && isExportedSymbol(checker, direct) ? direct : forwardedSymbol(checker, direct);
    const target = implementation(symbol?.sym);
    if (!target?.body || !sources.has(target.getSourceFile().fileName) || target.getSourceFile() === root)
      continue;
    edges.push({ call, target });
  }
  if (edges.length !== 1) return;
  const { call, target } = edges[0];
  const shape = (type, depth = 0) => {
    if (depth > 4) return 'nested';
    if (type.isUnion())
      return type.types
        .map(t => shape(t, depth + 1))
        .sort()
        .join('|');
    for (const [flag, name] of [
      ['StringLike', 'string'],
      ['NumberLike', 'number'],
      ['BooleanLike', 'bool'],
      ['Undefined', 'undefined'],
      ['Null', 'null'],
      ['Any', 'dynamic'],
      ['Unknown', 'dynamic'],
      ['TypeParameter', 'dynamic'],
    ])
      if (type.flags & ts.TypeFlags[flag]) return name;
    if (checker.isArrayType(type)) return 'array<' + shape(checker.getTypeArguments(type)[0], depth + 1) + '>';
    if (type.getCallSignatures().length) return 'function';
    return (
      'object<' +
      type
        .getProperties()
        .slice(0, 10)
        .map(p => shape(checker.getTypeOfSymbolAtLocation(p, p.valueDeclaration ?? fn), depth + 1))
        .sort()
        .join(',') +
      '>'
    );
  };
  const typeOf = n => shape(checker.getTypeAtLocation(n));
  const returns = f => singleResult(f) ?? f.body.statements?.filter(ts.isReturnStatement).at(-1)?.expression;
  const sites = [site(root, returns(fn)), site(target.getSourceFile(), returns(target))];
  if (sites[0].path === sites[1].path) return;
  const args = call.arguments.map(typeOf);
  const typeErrors = [fn, target].map(f =>
    program
      .getSemanticDiagnostics(f.getSourceFile())
      .filter(d => d.start >= f.pos && d.start < f.end)
      .map(d => d.code)
      .filter(code => ![7006, 7016].includes(code))
      .sort(),
  );
  return { sites, program, call, link: { kind: 'named-import', args, typeErrors } };
}

function layoutGraph({ entry, sources, parseCss }) {
  const unit = parse(entry, sources.get(entry));
  const edges = [];
  for (const stmt of unit.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.moduleSpecifier.text.endsWith('.css')) continue;
    const path = suffix(entry, stmt.moduleSpecifier.text, sources);
    if (!path) continue;
    const stylesheet = parseCss(sources.get(path));
    for (const el of find(unit, n => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n))) {
      const attributes = el.attributes.properties.filter(ts.isJsxAttribute);
      const cls = attributes.find(a => a.name.text === 'className')?.initializer;
      if (!cls || !ts.isStringLiteral(cls)) continue;
      const attr = attributes.filter(
        a =>
          ts.isJsxExpression(a.initializer ?? {}) && (a.name.text === 'style' || a.name.text.startsWith('aria-')),
      );
      if (attr.length !== 1) continue;
      const name = attr[0].name.text;
      let expr = attr[0].initializer.expression;
      let property = null;
      if (name === 'style') {
        if (
          !ts.isObjectLiteralExpression(expr) ||
          expr.properties.length !== 1 ||
          !ts.isPropertyAssignment(expr.properties[0])
        )
          continue;
        property = expr.properties[0].name.getText(unit);
        expr = expr.properties[0].initializer;
      }
      for (const rule of stylesheet.nodes) {
        if (rule.type !== 'rule' || rule.selector !== '.' + cls.text || rule.nodes.length !== 1) continue;
        const decl = rule.nodes[0];
        if (decl.type !== 'decl' || decl.important) continue;
        const start = decl.source.start.offset + decl.prop.length + decl.raws.between.length;
        if (sources.get(path).slice(start, start + decl.value.length) !== decl.value) continue;
        edges.push({
          sites: [
            site(unit, expr),
            {
              path,
              start,
              end: start + decl.value.length,
              before: decl.value,
              line: decl.source.start.line,
              column: decl.source.start.column + decl.prop.length + decl.raws.between.length,
            },
          ],
          binding: () => 'state',
          link: {
            kind: 'stylesheet-import',
            attribute: name,
            property,
            declaration: decl.prop,
            classSlot: '?prop.selector',
          },
        });
      }
    }
  }
  if (edges.length === 1) return edges[0];
}

function parts(node) {
  const out = [];
  function walk(n) {
    const children = n.getChildren();
    if (children.length) return [n.kind, ...children.map(walk)];
    out.push(n);
    return n.kind;
  }
  return { tree: walk(node), leaves: out };
}

const standardMethod = n =>
  ts.isPropertyAccessExpression(n.parent) &&
  n.parent.name === n &&
  ts.isCallExpression(n.parent.parent) &&
  n.parent.parent.expression === n.parent &&
  [String.prototype, Array.prototype].some(proto => Object.hasOwn(proto, n.text)) &&
  n.text !== 'constructor';
function atom(n, side) {
  if (ts.isIdentifier(n)) {
    if (standardMethod(n)) return;
    const prop =
      (ts.isPropertyAccessExpression(n.parent) || ts.isPropertyAssignment(n.parent)) && n.parent.name === n;
    return [prop ? '?prop' : '?id', prop ? 'property' : 'symbol.' + side, n.text];
  }
  if (ts.isStringLiteral(n) || ts.isNumericLiteral(n))
    return ['?T', (ts.isNumericLiteral(n) ? 'number.' : 'string.') + side, n.getText()];
}
const tokenKey = info => JSON.stringify(info);
const cssValue = s =>
  typeof s === 'string' && /^[a-zA-Z0-9%#.,() /-]{1,100}$/.test(s) && !/url|expression|var\(|attr\(/i.test(s);
const cssPattern = value =>
  value.replace(/#[a-f\d]{3,8}|\d*\.?\d+/gi, m => (m.startsWith('#') ? '?color' : '?number'));

export function analyzeEdge(problem) {
  try {
    const graph = problem.kind === 'layout' ? layoutGraph(problem) : tsGraph(problem);
    if (!graph) return null;
    if (graph.program)
      return { problem, ...graph, signature: { link: graph.link, trace: [...new Set(problem.trace)].sort() } };
    const slots = new Map();
    const bindings = {};
    const before = graph.sites.map((s, side) => {
      if (!s.node) return { css: cssPattern(s.before) };
      const { tree, leaves } = parts(s.node);
      const pattern = leaves.map(n => {
        const info = atom(n, side);
        if (!info) return n.getText();
        const key = tokenKey(info);
        if (!slots.has(key)) {
          const variable = info[0] + slots.size;
          bindings[variable] = n.getText();
          slots.set(key, { variable, type: info[0] === '?id' ? graph.binding(n, side) : info[1] });
        }
        return slots.get(key);
      });
      return { tree, pattern };
    });
    const signature = { link: graph.link, trace: [...new Set(problem.trace)].sort(), before };
    return { problem, sites: graph.sites, signature, slots, bindings, program: graph.program, call: graph.call };
  } catch {
    return null;
  }
}

function replacement(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\r\n]|\/[*/]/.test(value)) invalid();
  const text = value.trim();
  const unit = parse('candidate.ts', 'const value = (' + text + ');');
  const expression = unit.statements[0]?.declarationList?.declarations[0]?.initializer?.expression;
  if (
    unit.parseDiagnostics.length ||
    unit.statements.length !== 1 ||
    !expression ||
    expression.getText(unit) !== text
  )
    invalid();
  return expression;
}

export function preparePatch(edge, patch) {
  return edge.sites.map(({ node, ...site }, i) => {
    const after = (i ? patch.dependency : patch.caller)?.trim();
    if (!after || after === site.before.trim()) invalid();
    if (node) {
      const expr = replacement(after);
      if (
        edge.problem.kind === 'layout' &&
        !(
          ts.isNumericLiteral(expr) ||
          (ts.isStringLiteral(expr) && cssValue(expr.text)) ||
          (ts.isIdentifier(expr) && Object.values(edge.bindings).includes(expr.text)) ||
          [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(expr.kind)
        )
      )
        invalid();
    } else if (!cssValue(after)) invalid();
    return { ...site, after };
  });
}
export function fromHunks(edge, hunks) {
  return hunks
    .map(({ fileName: path, start, end, replacement: after }) => {
      const sf = edge.program.getSourceFile(path);
      const { line, character } = sf.getLineAndCharacterOfPosition(start);
      return { path, start, end, after, before: sf.text.slice(start, end), line: line + 1, column: character + 1 };
    })
    .sort((a, b) => Number(b.path === edge.problem.entry) - Number(a.path === edge.problem.entry));
}
export function extractOperator(edge, patch) {
  const changes = preparePatch(edge, patch);
  if (edge.program) {
    const sources = new Map(edge.problem.sources);
    for (const { path, start, end, after } of changes) {
      const src = sources.get(path);
      sources.set(path, src.slice(0, start) + after + src.slice(end));
    }
    return {
      schema: 'islx.relational-edit/v1',
      trigger: edge.signature,
      ...extractMultiFileOperator({ preProgram: edge.program, postProgram: createGraphProgram(sources) }),
    };
  }
  const after = [patch.caller, patch.dependency].map((text, side) => {
    if (typeof text !== 'string' || text.trim() === edge.sites[side].before.trim()) invalid();
    if (!edge.sites[side].node) {
      if (!cssValue(text)) invalid();
      return { css: text.trim() };
    }
    const expr = replacement(text);
    const { tree, leaves } = parts(expr);
    const chunks = [];
    let previous = expr.getStart();
    for (const n of leaves) {
      const gap = expr.getSourceFile().text.slice(previous, n.getStart());
      if (!/^\s*$/.test(gap)) invalid();
      if (gap) chunks.push(gap);
      const info = atom(n, side);
      const slot = info && edge.slots.get(tokenKey(info));
      if (slot) chunks.push(slot);
      else {
        // Only structural literals can be introduced without a source binding.
        if (
          info &&
          !(ts.isNumericLiteral(n) && /^[01]$/.test(n.text)) &&
          !(edge.problem.kind === 'layout' && ts.isStringLiteral(n) && cssValue(n.text))
        )
          invalid();
        if (
          ts.isTemplateLiteralToken(n) ||
          [
            ts.SyntaxKind.ThisKeyword,
            ts.SyntaxKind.SuperKeyword,
            ts.SyntaxKind.ImportKeyword,
            ts.SyntaxKind.NewKeyword,
          ].includes(n.kind)
        )
          invalid();
        chunks.push(n.getText());
      }
      previous = n.end;
    }
    return { tree, chunks };
  });
  return { schema: 'islx.relational-edit/v1', trigger: edge.signature, after };
}

// Existing v1 teaching reservations and named-import receipts included the
// parent kind. Reconstruct it from the target, never from the supplied receipt.
export function reservationSignature(edge) {
  if (!edge.call || edge.signature.link.kind !== 'named-import') return edge.signature;
  return { ...edge.signature, link: { ...edge.signature.link, callParent: edge.call.parent.kind } };
}

export function matchesTrigger(edge, trigger) {
  const signature = trigger?.link?.callParent === undefined ? edge.signature : reservationSignature(edge);
  return isDeepStrictEqual(signature, trigger);
}

export function instantiate(edge, op) {
  if (!edge || op?.schema !== 'islx.relational-edit/v1' || !matchesTrigger(edge, op.trigger)) return null;
  try {
    if (edge.program) {
      const found = coordinatedCandidates({
        program: edge.program,
        operator: op,
        faultSliceFiles: [edge.problem.entry],
      }).next();
      return found.done ? null : fromHunks(edge, found.value);
    }
    const changes = edge.sites.map(({ node, ...site }, side) => {
      const { css, chunks } = op.after[side];
      const after = css ?? chunks.map(c => (typeof c === 'string' ? c : edge.bindings[c.variable])).join('');
      return { ...site, after };
    });
    // Reparse and re-unify at the destination, including the postimage ASTs.
    const again = extractOperator(edge, { caller: changes[0].after, dependency: changes[1].after });
    return isDeepStrictEqual(again, op) ? changes : null;
  } catch {
    return null;
  }
}
