/**
 * Which tests failed and why, read from what `node --test` (TAP or spec) and Vitest print. For whoever has to fix them:
 * a few lines, instead of thousands about tests that passed, or another run of the whole suite.
 */
import { realpathSync } from 'node:fs';

const MAX_LISTED = 15;
const MAX_TEXT = 160;
const WHOLE_FILE = '(whole file)';

const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);
const unquote = (text) => /^(['"])(.*)\1$/s.exec(text)?.[2] ?? text;

/** The first line of an error. One that ends in a colon says what is wrong below it: the two values, or how they differ. */
function reasonOf(lines) {
  const end = lines.findIndex((l) => /^\s*(?:at |❯ )/.test(l));
  const [first = '', ...rest] = (end < 0 ? lines : lines.slice(0, end)).map((l) => l.trim()).filter((l) => l && l !== '+ actual - expected');
  if (!first.endsWith(':')) return unquote(first);
  const diff = rest.filter((l) => /^[+-] /.test(l)).slice(0, 2);
  return [first, ...(diff.length ? diff : rest.slice(0, 1))].join(' ');
}

/** Why a file did not load. Node only prints that above the result of the file, which itself says "test failed". */
function loadError(lines, at) {
  for (let i = at - 1; i >= 0 && !/^(?:(?:not )?ok \d|[✔✖▶] )/.test(lines[i]); i--) {
    const error = /^(?:# )?(\w*Error(?: \[\w+\])?: .+)/.exec(lines[i]);
    if (error) return error[1];
  }
  return 'The file ended with an error before its tests ran.';
}

function fromTap(lines) {
  const found = [];
  lines.forEach((line, i) => {
    const [, indent, title] = /^(\s*)not ok \d+ - (.*)$/.exec(line) ?? [];
    // `\#` is part of a name, and ` # TODO` says that it may fail.
    if (title === undefined || lines[i + 1] !== `${indent}  ---` || / # (?:TODO|SKIP)\b/i.test(title)) return;
    const end = lines.indexOf(`${indent}  ...`, i);
    const about = lines.slice(i + 2, end < 0 ? undefined : end).map((l) => l.slice(indent.length + 2));
    const field = (key) => about.find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2);
    if (field('failureType') === "'subtestsFailed'") return; // The ones that failed in it have their own entry.
    const name = title.replace(/\\([\\#])/g, '$1');
    const file = unquote(field('location') ?? '').replace(/:\d+:\d+$/, '');
    let error = [field('error') ?? ''];
    if (/^[|>]-?$/.test(error[0])) {
      const from = about.findIndex((l) => l.startsWith('error: ')) + 1;
      const next = about.findIndex((l, n) => n >= from && /^\S/.test(l));
      error = about.slice(from, next < 0 ? undefined : next);
    }
    const whole = name === file || name.endsWith(`/${file}`) || file.endsWith(`/${name}`);
    found.push(whole ? { file, name: WHOLE_FILE, reason: loadError(lines, i) } : { file, name, reason: reasonOf(error) });
  });
  return found;
}

function fromSpec(lines) {
  const start = lines.lastIndexOf('✖ failing tests:');
  if (start < 0) return [];
  const found = [];
  const marks = lines.flatMap((l, i) => (i > start && /^test at .+:\d+:\d+$/.test(l) ? [i] : []));
  for (const [n, i] of marks.entries()) {
    const file = lines[i].slice('test at '.length).replace(/:\d+:\d+$/, '');
    const name = /^✖ (.*?)(?: \([\d.]+ms\))?$/.exec(lines[i + 1] ?? '')?.[1];
    if (!name || / # (?:TODO|SKIP)\b/i.test(name)) continue;
    // A file is named by its full path here, and `test at` has it from the folder of the run.
    const whole = name === file || name.endsWith(`/${file}`);
    found.push(whole
      ? { file, name: WHOLE_FILE, reason: loadError(lines, lines.findIndex((l) => l.startsWith(`✖ ${name}`))) }
      : { file, name, reason: reasonOf(lines.slice(i + 2, marks[n + 1])) });
  }
  return found;
}

function fromVitest(lines) {
  const start = lines.findIndex((l) => /^⎯+ Failed (?:Suites|Tests) \d+ ⎯+$/.test(l.trim()));
  if (start < 0) return [];
  const found = [];
  let same = []; // Tests that failed with the same error are listed above it together.
  for (let i = start + 1; i < lines.length; i++) {
    const title = /^ FAIL {2}(?:\|[^|]+\| )?(.+)$/.exec(lines[i])?.[1];
    if (title) {
      const [file, ...names] = title.replace(/ \[ .+ \]$/, '').split(' > ');
      same.push({ file, name: names.join(' > ') || WHOLE_FILE });
    } else if (same.length && lines[i].trim()) {
      const reason = reasonOf(lines.slice(i, i + 20));
      found.push(...same.map((t) => ({ ...t, reason })));
      same = [];
    }
  }
  return found;
}

const realRoot = (root) => {
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
};

const keyOf = ({ file, name }) => JSON.stringify([file, name]);

/** Every failed test in the output of a run in `root`, once each. Empty when it names none. */
export function readFailures(output, root = '') {
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/);
  const roots = root ? [realRoot(root), root] : []; // Node prints the real path, and temp folders on a Mac are links.
  const short = (text) => roots.reduce((t, r) => t.replaceAll(`file://${r}/`, '').replaceAll(`${r}/`, ''), text);
  const found = [...fromTap(lines), ...fromSpec(lines), ...fromVitest(lines)]
    .map(({ file, name, reason }) => ({ file: short(file), name: clip(short(name)), reason: clip(short(reason)) }));
  return [...new Map(found.map((t) => [keyOf(t), t])).values()];
}

/**
 * The failures to show: how many, and the first of them. `before` is what failed without the change. The ones that did
 * not are marked and go first.
 */
export function summarizeFailures(found, before = []) {
  if (!found.length) return null;
  const known = new Set(before.map(keyOf));
  const isNew = (t) => known.size > 0 && !known.has(keyOf(t));
  const tests = [...found.filter(isNew).map((t) => ({ ...t, isNew: true })), ...found.filter((t) => !isNew(t))].slice(0, MAX_LISTED);
  return { total: found.length, files: new Set(found.map((t) => t.file)).size, tests, more: found.length - tests.length };
}

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The same in words, for an agent. */
export const failureText = ({ total, files, tests, more }) => [
  `${count(total, 'test')} failed in ${count(files, 'file')}:`,
  ...tests.map((t) => `- ${t.file} :: ${t.name}${t.isNew ? ' (does not fail without the change)' : ''}${t.reason ? `\n  ${t.reason}` : ''}`),
  ...(more ? [`+${more} more`] : []),
].join('\n');
