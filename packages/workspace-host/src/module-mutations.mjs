// One contiguous substitution per file. Prefer structural fixes over
// individual operator flips, then use the same lessons as scalar search.
import ts from 'typescript';
import { isDeepStrictEqual } from 'node:util';
import { lessons } from './repair-lessons.mjs';

const rules = lessons.filter(l => l.kind === 'binary' || l.kind === 'call');

export function mutations(unit, failures) {
  const slots = [];
  const text = node => node.getText(unit);
  function add(node, after, priority = 0) {
    const start = node.getStart(unit);
    const { line, character } = unit.getLineAndCharacterOfPosition(start);
    if (after.length <= 256 && !/[\r\n]/.test(after) && !/[\r\n]/.test(text(node)))
      slots.push({ path: unit.fileName, start, end: node.end, after, line: line + 1, column: character + 1, priority });
  }
  function insertBefore(node, statement, priority = 1) {
    const start = node.getStart(unit);
    const { line, character } = unit.getLineAndCharacterOfPosition(start);
    if (character < 128 && statement.length < 128)
      slots.push({ path: unit.fileName, start, end: start, line: line + 1, column: character + 1,
        after: statement + (unit.text.includes('\r\n') ? '\r\n' : '\n') + ' '.repeat(character), priority });
  }
  // Infer boundary handling from the shape of witnesses. Never copy
  // example strings, property names or numeric answers into the proposal.
  function boundaries(fn) {
    const rows = failures.filter(r => r.file === unit.fileName && r.exportName === fn.name?.text);
    const first = fn.body.statements[0];
    if (!rows.length || !first) return;
    for (const [i, param] of fn.parameters.entries()) {
      if (param.dotDotDotToken || !ts.isIdentifier(param.name)) continue;
      const name = text(param.name);
      const nullish = rows.filter(r => r.args[i] === null || r.args[i]?.__darwinTag === 'undefined');
      if (nullish.length && !param.initializer) {
        // A variadic merge returns the destination. Box before iteration
        // if nullish targets should yield records, retaining object identity.
        const last = fn.body.statements.at(-1);
        if (i === 0 && fn.parameters[1]?.dotDotDotToken && ts.isReturnStatement(last) &&
            last.expression && text(last.expression) === name &&
            nullish.every(r => r.expected && typeof r.expected === 'object' && !Array.isArray(r.expected) &&
              !Object.hasOwn(r.expected, '__darwinTag')))
          insertBefore(first, name + ' = Object(' + name + ');', -1);
        if (nullish.every(r => isDeepStrictEqual(r.args[i], r.expected))) {
          // An in-place operation can be a no-op for empty or non-list
          // inputs. Consider both the destination and any array-like input.
          const lists = fn.parameters.filter(p => !p.dotDotDotToken && ts.isIdentifier(p.name) &&
            ((p.type && /ArrayLike<|\[\]$/.test(text(p.type))) ||
              text(fn.body).includes('Array.from(' + text(p.name) + ')') ||
              text(fn.body).includes(text(p.name) + '.length')));
          if (lists.includes(param)) {
            const empty = lists.map(p => '!' + text(p.name) + '?.length').join(' || ');
            insertBefore(first, 'if (' + empty + ') return ' + name + ';', -2);
          }
          insertBefore(first, 'if (' + name + ' == null) return ' + name + ';', -1);
        }
        if (nullish.every(r => Array.isArray(r.expected) && r.expected.length === 0))
          insertBefore(first, 'if (' + name + ' == null) return [];', -1);
      }
      if (rows.some(r => typeof r.args[i] === 'boolean') && param.type && /PropertyKey|Iteratee/.test(text(param.type))) {
        let rule = "if (typeof " + name + " === 'boolean') " + name + ' = String(' + name + ');';
        if (nullish.length && param.initializer && ts.isIdentifier(param.initializer))
          rule += ' else if (' + name + ' == null) ' + name + ' = ' + text(param.initializer) + ';';
        insertBefore(first, rule, -1);
      }
      if (rows.some(r => typeof r.args[i] === 'string' && Array.isArray(r.expected)) && ts.isIfStatement(first)) {
        const condition = first.expression;
        if (ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken &&
            ts.isCallExpression(condition.operand) && condition.operand.arguments.some(a => text(a) === name))
          add(condition, text(condition) + " && typeof " + name + " !== 'string'", -1);
      }
    }
    // Normalize signed zero only in the return path producing that mismatch.
    if (rows.some(r => Array.isArray(r.actual) && Array.isArray(r.expected) &&
        r.actual.some((v, i) => v?.__darwinTag === '-0' && r.expected[i] === 0))) {
      for (const stmt of fn.body.statements) {
        if (!ts.isReturnStatement(stmt) || !stmt.expression || !ts.isCallExpression(stmt.expression)) continue;
        // TypeScript represents both signs as the same numeric literal type.
        const zero = unit.fileName.endsWith('.ts') ? '0 as typeof value' : '0';
        add(stmt.expression, text(stmt.expression) + '.map(value => Object.is(value, -0) ? ' + zero + ' : value)', -1);
      }
    }
  }
  function visit(node) {
    if (ts.isTypeNode(node)) return;
    if (ts.isFunctionDeclaration(node) && node.body) boundaries(node);
    // JS coerces both zeroes to "0" when indexing. Preserve the sign
    // when a path segment is being used as a property key.
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const value = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      const block = node.parent.parent.parent;
      if (ts.isElementAccessExpression(value) && ts.isIdentifier(value.expression) &&
          ts.isIdentifier(value.argumentExpression) && ts.isBlock(block) &&
          text(block).includes('[' + text(node.name) + ']'))
        add(value, '(Object.is(' + text(value) + ", -0) ? '-0' : " + text(value) + ')');
    }
    if (ts.isCallExpression(node)) {
      const callee = text(node.expression);
      const [arg] = node.arguments;
      if (callee === 'Number.isNaN' && arg && ts.isIdentifier(arg)) {
        // Skip values that are unordered or would coerce to zero.
        const item = text(arg);
        add(node, '(' + item + " == null || typeof " + item + " === 'symbol' || " + text(node) + ')');
      }
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (method === 'slice' || method === 'substring') {
          for (const index of node.arguments) {
            if (ts.isBinaryExpression(index) && index.operatorToken.kind === ts.SyntaxKind.MinusToken &&
                ts.isPropertyAccessExpression(index.left) && index.left.name.text === 'length')
              add(index, 'Math.max(0, ' + text(index) + ')');
          }
        }
        if (method === 'map' && arg && ts.isArrowFunction(arg) && ts.isCallExpression(arg.body) &&
            ts.isPropertyAccessExpression(arg.body.expression) && arg.body.expression.name.text === 'toString')
          add(node, text(node) + ".join('').split('')");
      }
      for (const r of rules) if (r.kind === 'call' && r.from === callee) add(node.expression, r.to, 2);
    }
    if (ts.isBinaryExpression(node)) {
      const op = text(node.operatorToken);
      if (['==', '==='].includes(op) && ['null', 'undefined'].includes(text(node.right))) {
        const access = node.left;
        // A present key can legitimately contain null or undefined.
        if (ts.isElementAccessExpression(access) && ts.isIdentifier(access.argumentExpression))
          add(node, '!(' + text(access.argumentExpression) + ' in Object(' + text(access.expression) + '))');
        // If a lookup is cached, preserve its default-value branch but
        // prevent an absent-key fallback from overriding a present value.
        const condition = node.parent;
        if (ts.isIdentifier(access) && ts.isIfStatement(condition) && ts.isBlock(condition.thenStatement) &&
            ts.isBlock(condition.parent)) {
          const fallback = condition.thenStatement.statements[0];
          const prev = condition.parent.statements[condition.parent.statements.indexOf(condition) - 1];
          const decl = prev && ts.isVariableStatement(prev) && prev.declarationList.declarations[0];
          const lookup = decl && decl.initializer;
          if (fallback && ts.isIfStatement(fallback) && lookup && ts.isElementAccessExpression(lookup) &&
              text(decl.name) === text(access) && ts.isIdentifier(lookup.argumentExpression))
            add(fallback.expression, '!(' + text(lookup.argumentExpression) + ' in Object(' +
              text(lookup.expression) + ')) && (' + text(fallback.expression) + ')');
        }
      }
      const logical = ['&&', '||', '??'].includes(op);
      for (const r of rules) if (r.kind === 'binary' && r.from === op)
        add(node.operatorToken, r.to, logical ? 4 : 3);
    }
    // Normalize an out-of-domain count once, after a possible curry guard,
    // so the string and array branches agree.
    if (ts.isFunctionDeclaration(node) && node.body && node.parameters.length === 2 &&
        node.parameters.every(p => ts.isIdentifier(p.name))) {
      const [n, list] = node.parameters.map(p => text(p.name));
      const statements = node.body.statements;
      const first = statements[0] && ts.isIfStatement(statements[0]) &&
        text(statements[0].expression).includes('arguments.length') ? statements[1] : statements[0];
      const body = text(node.body);
      if (first && body.includes(list + '.slice(') && (body.includes(list + '.length') || body.includes(', ' + n + ')')))
        insertBefore(first, 'if (' + n + ' < 0) ' + n + ' = ' + list + '.length;');
    }
    ts.forEachChild(node, visit);
  }
  visit(unit);
  return slots;
}
