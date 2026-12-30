import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { readEditText } from './edit-atomic.mjs';
import { parseContractFunction } from './edit-contracts.mjs';
import { digest } from './edit-versions.mjs';

const maxChars = 24_000;
const maxBytes = maxChars * 3;

// Only read raw local objects. Explicit roots prevent discovery in a parent
// repository. Drop inherited repository selectors, credentials and helpers.
function localGit(root) {
  const dir = join(root, '.git');
  const stat = lstatSync(dir);
  if (!stat.isDirectory() && !stat.isFile()) return null;
  const deadline = performance.now() + 1500;
  return (...args) => {
    const timeout = Math.ceil(deadline - performance.now());
    if (timeout < 1) throw new Error('Git lookup timed out.');
    return execFileSync('git', [
      '--no-pager', '--literal-pathspecs', '--git-dir=' + dir, '--work-tree=' + root,
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull, ...args,
    ], {
      cwd: root, stdio: 'pipe', timeout, killSignal: 'SIGKILL', maxBuffer: maxBytes,
      env: {
        PATH: process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git', 'cmd') : '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
        GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
      },
    });
  };
}

function unfiltered(git, path, options) {
  const attributes = ['filter', 'working-tree-encoding', 'ident'];
  const data = git('check-attr', '-z', ...options, ...attributes, '--', path).toString().split('\0');
  return data.length === attributes.length * 3 + 1 && attributes.every((attr, i) =>
    data[3 * i] === path && data[3 * i + 1] === attr && ['unspecified', 'unset'].includes(data[3 * i + 2]));
}

function approvedText(git, path, hash, source, entry) {
  const match = (source === 'index'
    ? /^100(?:644|755) ([0-9a-f]{40}|[0-9a-f]{64}) 0\t/
    : /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t/).exec(entry.toString());
  // No missing entries, symlinks, gitlinks or unresolved merge stages.
  if (!match || entry.toString().slice(match[0].length) !== path + '\0') throw new Error('Unsupported Git entry.');
  const size = Number(git('cat-file', '-s', match[1]));
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes) return null;
  const bytes = git('cat-file', 'blob', match[1]);
  if (bytes.length !== size || !isUtf8(bytes) || bytes.includes(0) || digest(bytes) !== hash) return null;
  return bytes.toString();
}

// parseContractFunction validates the declaration. Only display the arithmetic
// subset the verifier understands, with no hidden trivia, calls or literals
// other than decimal integers. Full contract verification still runs separately.
function expressionText({ expression, params, ts }) {
  const text = expression.getText();
  if (text.length > 1000 || /[^A-Za-z0-9_ ()+*-]/.test(text)) return null;
  const { MinusToken, PlusToken, AsteriskToken } = ts.SyntaxKind;
  function supported(node) {
    if (ts.isIdentifier(node)) return params.includes(node.text);
    if (ts.isNumericLiteral(node)) return /^(0|[1-9]\d*)$/.test(node.getText()) && Number.isSafeInteger(Number(node.text));
    if (ts.isParenthesizedExpression(node)) return supported(node.expression);
    if (ts.isPrefixUnaryExpression(node)) return node.operator === MinusToken && supported(node.operand);
    return ts.isBinaryExpression(node) && [PlusToken, MinusToken, AsteriskToken].includes(node.operatorToken.kind)
      && supported(node.left) && supported(node.right);
  }
  return supported(expression) ? text : null;
}

export function recoverFunctionSource(root, path, currentText, approvedHash) {
  try {
    if (typeof currentText !== 'string' || !currentText || currentText.length > maxChars ||
        typeof approvedHash !== 'string' || !/^[0-9a-f]{64}$/.test(approvedHash) ||
        digest(currentText) === approvedHash || readEditText(root, path) !== currentText) return null;
    const before = parseContractFunction(path, currentText);
    const beforeExpression = expressionText(before);
    if (!beforeExpression) return null;
    const git = localGit(realpathSync.native(root));
    if (!git || !unfiltered(git, path, []) || !unfiltered(git, path, ['--cached'])) return null;
    // The NUL-terminated records include the mode, object ID and exact path.
    // A HEAD fallback must also bind the staged version the user reviewed.
    const entries = [];
    for (const source of ['index', 'HEAD']) {
      const entry = source === 'index'
        ? git('ls-files', '--stage', '-z', '--', path)
        : git('ls-tree', '-z', 'HEAD', '--', path);
      entries.push(entry);
      const text = approvedText(git, path, approvedHash, source, entry);
      if (!text || text.length > maxChars) continue;
      const after = parseContractFunction(path, text);
      const afterExpression = expressionText(after);
      if (!afterExpression || beforeExpression === afterExpression || before.prefix !== after.prefix ||
          before.suffix !== after.suffix || readEditText(root, path) !== currentText) return null;
      return { source, text, beforeExpression, afterExpression, gitBinding: digest(Buffer.concat(entries)) };
    }
  } catch {
    // Missing local objects and unsupported source never expose Git output.
  }
  return null;
}
