import { createRequire } from 'node:module';
import { lessons } from './repair-lessons.mjs';

const require = createRequire(import.meta.url);
const tokens = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z]+|\d+/g) ?? [];
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');

// Bind only to a parsed node in an authorized snapshot. Suggestions are data:
// execution stays with the calling runtime and its normal edit transaction.
export function repairChoices(path, text, prompt) {
  if (!/\.[cm]?[jt]sx?$/i.test(path) || text.length > 64000 || !text) return [];
  const ts = require('typescript');
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) return [];
  const parts = prompt.split('</conversation_so_far>');
  const issue = parts.at(-1).slice(-2400);
  const latest =
    parts.length > 1
      ? (parts
          .at(-2)
          .split('\n')
          .findLast((line) => line.startsWith('User: ')) ?? '')
      : '';
  // File and function names are location hints, never evidence of the intended
  // operation (e.g. "filter.ts" is not a request to replace Array.map).
  const request =
    latest +
    ' ' +
    issue.replaceAll(path, ' ').replace(/\bone (?:minimal |small |single )?(?:exact.text )?edit\b/gi, '');
  const words = new Set(tokens(request));
  const symbols = new Set(request.match(/[A-Za-z_$][\w$]*/g));
  const intent = new Set(tokens(request.replace(/\b\w+[A-Z]\w+\b/g, ' ')));
  const overlap = (s) => new Set(tokens(s).filter((w) => words.has(w))).size;
  const ints = [
    ...new Set(
      tokens(request)
        .map((w) => (numbers.includes(w) ? numbers.indexOf(w) : Number(w)))
        .filter((n) => Number.isSafeInteger(n) && n >= 0),
    ),
  ].slice(0, 8);
  const imports = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const el of bindings.elements) {
        const name = el.name.text;
        if (!el.isTypeOnly && symbols.has(name)) imports.push(name);
      }
  }
  const found = [];
  // "Round ... up" and "round ... down" describe directed rounding, even
  // when another part of the request also mentions nearest values.
  const round = new Set(
    [...request.matchAll(/\bround(?:ing)?\b(?:\s+[\w-]+){0,5}?\s+(up|down)\b/gi)].map((match) =>
      match[1].toLowerCase() === 'up' ? 'Math.ceil' : 'Math.floor',
    ),
  );
  const compass = ['north', 'south', 'east', 'west'].filter((direction) => intent.has(direction));
  const rules = lessons.map((r) => ({
    ...r,
    weight: tokens(
      r.terms.replace(
        /\b(?:keep|preserve|up|to|at|same|change|only|must|allow|include|all|more|than|any|and)\b/g,
        '',
      ),
    ).filter((w) => intent.has(w)).length,
  }));
  function add(r, node, start, end, replacement, bonus = 0) {
    if (
      round.size &&
      ['Math.floor', 'Math.ceil', 'Math.round', 'Math.trunc'].includes(r.to) &&
      (round.size !== 1 || !round.has(r.to))
    )
      return;
    const target = node.getText(source);
    if (target.length > 180 || target.includes('\n') || end <= start || found.length > 256) return;
    const offset = node.getStart(source);
    if (text.indexOf(target) !== offset || text.indexOf(target, offset + 1) !== -1) return;
    const after = target.slice(0, start - offset) + replacement + target.slice(end - offset);
    if (target === after) return;
    let scope = '';
    let focus = 0;
    let affinity = 0;
    for (let owner = node; owner.parent; owner = owner.parent) {
      // Preserve branch identity when expressions in adjacent handlers look
      // alike. Only compare literal guards, never execute a condition.
      if (
        ts.isIfStatement(owner) &&
        compass.length === 1 &&
        owner.thenStatement.getStart(source) <= offset &&
        owner.thenStatement.end >= offset
      ) {
        const condition = owner.expression;
        if (
          ts.isCallExpression(condition) &&
          ts.isPropertyAccessExpression(condition.expression) &&
          condition.expression.name.text === 'includes' &&
          condition.arguments.length === 1 &&
          ts.isStringLiteral(condition.arguments[0])
        ) {
          const value = condition.arguments[0].text.toLowerCase();
          if (value === compass[0] || value === compass[0][0]) affinity += 4;
        }
      }
      // Arithmetic inside a sorting callback is a comparator. Aggregation
      // belongs in a reducer, even when both expressions share the operator.
      if (ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression)) {
        const method = owner.expression.name.text;
        if (r.id === 'sum' && (method === 'sort' || method === 'toSorted')) return;
        if (r.id === 'sum' && method === 'reduce') affinity += 3;
      }
      if (ts.isFunctionLike(owner) || ts.isVariableDeclaration(owner)) {
        const name = owner.name?.getText(source);
        if (name && name.length <= 64) {
          scope ||= name;
          if (name.length > 1 && symbols.has(name)) focus = 2;
        }
      }
    }
    const line = source.getLineAndCharacterOfPosition(offset).line + 1;
    if (!r.weight && !bonus) return;
    if (r.id === 'clamp-low' || r.id === 'clamp-high') {
      const identifiers = new Set(tokens(target.split('(').slice(1).join(' ')));
      const bounds = r.id === 'clamp-low' ? ['min', 'minimum', 'floor'] : ['max', 'maximum', 'ceiling'];
      if (bounds.some((w) => identifiers.has(w))) affinity += 2;
      for (const dimension of ['width', 'height']) {
        if (intent.has(dimension) && (identifiers.has(dimension) || identifiers.has(dimension[0])))
          affinity += 2;
      }
    }
    const score = bonus + focus + affinity + r.weight * 3 + Math.min(2, overlap(target));
    found.push({ lesson: r.id, target, replacement: after, line, scope, score });
  }
  function visit(n) {
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken;
      const key = op.getText(source);
      for (const r of rules) {
        if (r.kind === 'binary' && key === r.from) {
          add(r, n, op.getStart(source), op.end, r.to);
        }
        if (
          r.kind === 'threshold' &&
          r.weight &&
          ['<', '>', '<=', '>='].includes(key) &&
          ts.isNumericLiteral(n.right)
        ) {
          for (const v of ints) add(r, n, n.right.getStart(source), n.right.end, String(v));
        }
      }
    } else if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      ts.isNumericLiteral(n.initializer)
    ) {
      const rule = rules.find((r) => r.kind === 'constant');
      if (rule.weight)
        for (const v of ints) add(rule, n, n.initializer.getStart(source), n.initializer.end, String(v));
    } else if (ts.isCallExpression(n)) {
      const fn = n.expression;
      for (const r of rules) {
        if (!r.weight) continue;
        if (r.kind === 'call' && fn.getText(source) === r.from) add(r, n, fn.getStart(source), fn.end, r.to);
        if (r.kind === 'method' && ts.isPropertyAccessExpression(fn) && fn.name.text === r.from)
          add(r, n, fn.name.getStart(source), fn.name.end, r.to);
      }
    } else if (ts.isConditionalExpression(n) && ts.isBinaryExpression(n.condition)) {
      const { left, right, operatorToken } = n.condition;
      const val = n.whenFalse;
      if (
        ts.isIdentifier(left) &&
        operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        right.kind === ts.SyntaxKind.NullKeyword &&
        n.whenTrue.kind === ts.SyntaxKind.NullKeyword &&
        ts.isIdentifier(val) &&
        val.text === left.text
      ) {
        for (const name of imports)
          add(
            rules.find((r) => r.kind === 'wrap'),
            n,
            val.getStart(source),
            val.end,
            name + '(' + val.text + ')',
            3,
          );
      }
    } else if (ts.isRegularExpressionLiteral(n)) {
      const rule = rules.find((r) => r.kind === 'regex');
      const raw = n.getText(source);
      if (rule.weight && raw.length <= 180 && raw.includes('|') && !/\\[|]|\[.*\|.*\]/.test(raw)) {
        const norm = (s) => (/\/[a-z]*i[a-z]*$/.test(raw) ? s.toLowerCase() : s);
        const quoted = [...request.matchAll(/["“]([a-zA-Z0-9 ]{1,60})["”]/g)].map((m) => m[1]);
        // Extend only literal alternatives. Never splice arbitrary regex syntax from a prompt.
        for (const m of raw.matchAll(/(?:\(\?:|\|)([a-zA-Z0-9 ]{1,60})(?=\||\))/g)) {
          let s = m[1];
          const at = m.index + m[0].length;
          const prefix = raw.slice(0, m.index).match(/(?:\\b|\^|\/)([a-zA-Z0-9 ]+)$/)?.[1] ?? '';
          for (const q of quoted) {
            let v = prefix && norm(q).startsWith(norm(prefix)) ? q.slice(prefix.length) : q;
            if (!v || norm(raw).includes(norm(v))) continue;
            add(
              rule,
              n,
              n.getStart(source) + at - s.length,
              n.getStart(source) + at,
              s + '|' + v,
              quoted.some((x) => norm(x) === norm(s)) || v !== q ? 4 : 0,
            );
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(source);
  return found
    .sort((a, b) => b.score - a.score || a.line - b.line)
    .filter(
      (entry, i, list) =>
        list.findIndex((v) => v.target === entry.target && v.replacement === entry.replacement) === i,
    )
    .filter((entry, i, list) => entry.score >= list[0].score - 2)
    .slice(0, 5)
    .map(({ score, ...entry }) => entry);
}
