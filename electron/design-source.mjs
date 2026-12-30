/**
 * From an element on a page back to the lines that wrote it, and whether this turn wrote them.
 *
 * Every location comes from the page or a source map, so none of it is trusted: a file is read only when its real path
 * is a source file inside the project (see safeFile).
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SOURCE_BYTES = 1024 * 1024;
const SOURCE_FILE = /\.(?:tsx|jsx|ts|js|mjs|vue|svelte|astro|html|css|scss)$/i;
const SCRIPT_FILE = /\.(?:tsx|jsx|ts|js|mjs)$/i;
const CLOSED = /(?:^|\/)(?:\.|node_modules(?:\/|$))/;

let typescript;
/** The app may run where the TypeScript package is not installed; then the lines around the target have to do. */
async function loadTypeScript() {
  typescript ??= import('typescript').then((m) => m.default ?? m).then((ts) => (typeof ts?.createSourceFile === 'function' ? ts : null), () => null);
  return typescript;
}

/** `file` as { file, text } relative to the project, or null when it is not a source file that may be read. */
function safeFile(rootDir, file) {
  try {
    const root = realpathSync(rootDir);
    const asked = resolve(root, file);
    const real = realpathSync(asked);
    if (!real.startsWith(root.endsWith(sep) ? root : root + sep)) return null;
    const path = relative(root, real).split(sep).join('/');
    if (CLOSED.test(path) || !SOURCE_FILE.test(path)) return null;
    // A link inside node_modules or a dot folder is as closed as the folder itself.
    const typed = relative(root, asked).split(sep).join('/');
    if (!typed.startsWith('..') && CLOSED.test(typed)) return null;
    const stat = statSync(real);
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) return null;
    return { file: path, text: readFileSync(real, 'utf8') };
  } catch {
    return null;
  }
}

const scriptKind = (ts, file) => ({ '.tsx': ts.ScriptKind.TSX, '.jsx': ts.ScriptKind.JSX, '.ts': ts.ScriptKind.TS })[extname(file).toLowerCase()] ?? ts.ScriptKind.JSX;

/**
 * The few lines around `path:line[:col]`: for TSX and JSX the element with its parent, when that is short enough;
 * for anything else twelve lines either side.
 */
export async function extractAstSliceFromLoc(sourceLoc, rootDir = process.cwd(), maxSnippetLines = 45) {
  try {
    const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(String(sourceLoc).trim());
    const source = match && safeFile(rootDir, match[1]);
    if (!source) return null;
    const targetLine = Number(match[2]);
    const targetCol = Number(match[3] ?? 1);
    const lines = source.text.split('\n');
    if (targetLine < 1 || targetCol < 1 || targetLine > lines.length) return null;

    const reach = Math.max(0, Math.min(12, Math.floor((maxSnippetLines - 1) / 2)));
    let from = Math.max(1, targetLine - reach);
    let to = Math.min(lines.length, targetLine + reach);
    let ownerComponent = null;

    const ts = SCRIPT_FILE.test(source.file) ? await loadTypeScript() : null;
    if (ts) {
      const sf = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true, scriptKind(ts, source.file));
      const lineAt = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
      const target = sf.getPositionOfLineAndCharacter(targetLine - 1, Math.min(targetCol - 1, lines[targetLine - 1].length));
      let element = null;
      const visit = (node) => {
        if (target < node.getStart(sf) || target >= node.getEnd()) return;
        const named = ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node) || ts.isFunctionExpression(node);
        if (named && node.name && ts.isIdentifier(node.name) && /^[A-Z]/.test(node.name.text)) ownerComponent = node.name.text;
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) element = node;
        ts.forEachChild(node, visit);
      };
      visit(sf);
      if (element) {
        const size = (node) => lineAt(node.getEnd()) - lineAt(node.getStart(sf)) + 1;
        if (ts.isJsxElement(element.parent) && size(element.parent) <= maxSnippetLines) element = element.parent;
        from = lineAt(element.getStart(sf));
        to = Math.min(lineAt(element.getEnd()), from + maxSnippetLines - 1);
        if (targetLine > to) {
          from = Math.max(1, targetLine - reach);
          to = Math.min(lines.length, targetLine + reach);
        }
      }
    } else if (/\.(?:vue|svelte|astro)$/i.test(source.file)) {
      ownerComponent = source.file.split('/').pop().replace(/\.\w+$/, '');
    }
    return {
      file: source.file, targetLine, targetCol, ownerComponent, sliceStartLine: from, sliceEndLine: to,
      jsxSnippet: lines.slice(from - 1, to).map((text, i) => `${String(from + i).padStart(4, ' ')} | ${text}`).join('\n'),
    };
  } catch {
    return null;
  }
}

/* ---------------- the elements a file writes ---------------- */

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const blank = (text) => text.replace(/[^\n]/g, ' ');

/** Elements of an HTML-like file in document order: { tag, id, cls, text, parent, start, open, end } as offsets. */
function markupNodes(text) {
  // Comments, scripts and styles keep their length, so offsets stay true.
  const clean = text.replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (_all, open, _tag, body, close) => open + blank(body) + close)
    .replace(/^---\n[\s\S]*?\n---/, blank);
  const nodes = [];
  const stack = [];
  const attr = (attrs, name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs)?.slice(1).find((v) => v !== undefined) ?? '';
  let at = 0;
  for (const m of clean.matchAll(/<(\/?)([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|\{[^{}]*\}|[^'">])*)>/g)) {
    if (stack.length) stack[stack.length - 1].text += clean.slice(at, m.index);
    at = m.index + m[0].length;
    if (m[1]) {
      const i = stack.findLastIndex((n) => n.tag === m[2]);
      if (i >= 0) for (const n of stack.splice(i)) n.end = at;
      continue;
    }
    const node = { tag: m[2], id: attr(m[3], 'id'), cls: attr(m[3], 'class'), text: '', parent: stack[stack.length - 1] ?? null, start: m.index, open: at, end: at };
    nodes.push(node);
    if (!VOID.test(m[2]) && !m[3].endsWith('/')) stack.push(node);
  }
  for (const n of stack) n.end = clean.length;
  return nodes;
}

/** The same list for TSX and JSX. */
function jsxNodes(ts, file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(ts, file));
  const nodes = [];
  const visit = (node, parent) => {
    let up = parent;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const attr = (name) => {
        const value = open.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === name)?.initializer;
        return value && ts.isStringLiteral(value) ? value.text : '';
      };
      up = {
        tag: open.tagName.getText(sf), id: attr('id'), cls: attr('className') || attr('class'), parent, start: node.getStart(sf), open: open.getEnd(), end: node.getEnd(),
        text: ts.isJsxElement(node) ? node.children.filter(ts.isJsxText).map((t) => t.text).join(' ') : '',
      };
      nodes.push(up);
    }
    ts.forEachChild(node, (child) => visit(child, up));
  };
  visit(sf, null);
  return nodes;
}

const squash = (text) => text.replace(/&amp;/g, '&').replace(/&(?:nbsp|#160);/g, ' ').replace(/\s+/g, ' ').trim();
const overlaps = (ranges, from, to) => ranges.some(([a, b]) => a <= to && b >= from);

/* ---------------- the style rules a turn changed ---------------- */

/** Selectors of the rules in `css` that hold a changed line. `firstLine` is where the text starts in its file. */
function selectorsAt(css, ranges, firstLine, module) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)\/\/[^\n]*/g, blank);
  const rules = [];
  const stack = [];
  let line = firstLine;
  let from = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') {
      const raw = text.slice(from, i);
      const rule = { prelude: raw.trim(), body: i + 1, start: line - (raw.trimStart().split('\n').length - 1), end: line, parent: stack[stack.length - 1] ?? null };
      rules.push(rule);
      stack.push(rule);
      from = i + 1;
    } else if (c === '}') {
      const rule = stack.pop();
      if (rule) { rule.end = line; rule.text = text.slice(rule.body, i); }
      from = i + 1;
    } else if (c === ';') from = i + 1;
  }
  const full = (rule) => {
    const above = rule.parent ? full(rule.parent) : [];
    if (rule.prelude.startsWith('@theme')) return ['*'];
    if (rule.prelude.startsWith('@')) return above;
    const own = rule.prelude.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean);
    return above.length ? above.flatMap((a) => own.map((s) => (s.includes('&') ? s.replaceAll('&', a) : `${a} ${s}`))) : own.map((s) => s.replace(/^&/, '*'));
  };
  const hit = new Set();
  for (const [a, b] of ranges) {
    for (let n = Math.max(a, firstLine); n <= Math.min(b, line); n++) {
      const inner = rules.filter((r) => r.start <= n && r.end >= n);
      // Rules are listed parent first, and one line can hold several whole rules.
      for (const r of inner) if (!inner.some((o) => o.parent === r)) hit.add(r);
    }
  }
  const out = new Set();
  for (const rule of hit) {
    const frames = rule.parent?.prelude.match(/^@(?:-webkit-)?keyframes\s+["']?([\w-]+)/) ?? rule.prelude.match(/^@(?:-webkit-)?keyframes\s+["']?([\w-]+)/);
    const from = frames ? rules.filter((r) => new RegExp(`animation[\\w-]*\\s*:[^;]*(?<![\\w-])${frames[1]}(?![\\w-])`).test(r.text ?? '')) : [rule];
    for (const s of from.flatMap(full)) {
      // What a rule does on hover or to ::before still belongs to the element it names.
      const plain = s.replace(/::[\w-]+(?:\([^)]*\))?/g, '').replace(/:(?:hover|focus(?:-visible|-within)?|active|visited|before|after|placeholder-shown|global|deep)(?![\w-])/g, '').replace(/^\(([^)]*)\)$/, '$1').trim() || '*';
      // CSS modules and scoped class names keep the written name inside the built one.
      out.add(module ? plain.replace(/\.([\w-]+)/g, '[class*="$1"]') : plain);
    }
  }
  return [...out];
}

/** Selectors of every style rule the turn changed, also inside <style>. */
function changedSelectors(files, rootDir) {
  const out = new Set();
  for (const f of files) {
    const source = /\.(?:css|scss|vue|svelte|astro|html)$/i.test(f.path) ? safeFile(rootDir, f.path) : null;
    if (!source) continue;
    const blocks = /\.s?css$/i.test(f.path) ? [[source.text, 1]]
      : [...source.text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style\s*>/gi)].map((m) => [m[2], source.text.slice(0, m.index + m[1].length).split('\n').length]);
    for (const [css, first] of blocks) for (const s of selectorsAt(css, f.lines, first, /\.module\.s?css$/i.test(f.path))) out.add(s);
  }
  return [...out].slice(0, 2000);
}

/* ---------------- one check's view of the project ---------------- */

/** Reads the app's --changed file; null when it is not one. */
export function readChanged(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.files)) return null;
  return {
    fresh: raw.fresh === true,
    files: raw.files.filter((f) => typeof f?.path === 'string').map((f) => ({
      path: f.path.replace(/^\.\//, ''), status: f.status === 'A' ? 'A' : 'M',
      lines: f.status === 'A' ? [[1, Infinity]] : (Array.isArray(f.lines) ? f.lines : []).filter((l) => Array.isArray(l) && l.every(Number.isFinite)),
    })),
  };
}

/**
 * @param {object} o
 * @param {string} o.root the project
 * @param {ReturnType<typeof readChanged>} [o.changed] what this turn wrote; without it everything counts as this turn's
 * @param {(url: string) => Promise<import('node:module').SourceMap | null>} [o.mapOf] the source map of a loaded script
 */
export function createSourceFinder({ root, changed = null, mapOf = async () => null }) {
  const sources = new Map();
  const read = (path) => {
    if (!sources.has(path)) sources.set(path, safeFile(root, path));
    return sources.get(path);
  };
  const nodeLists = new Map();
  const nodesOf = async (path) => {
    if (!nodeLists.has(path)) {
      const source = read(path);
      let nodes = [];
      try {
        const ts = source && SCRIPT_FILE.test(path) ? await loadTypeScript() : null;
        if (source) nodes = SCRIPT_FILE.test(path) ? (ts ? jsxNodes(ts, path, source.text) : []) : /\.s?css$/i.test(path) ? [] : markupNodes(source.text);
      } catch { /* a file mid-edit has no elements to offer */ }
      nodeLists.set(path, nodes);
    }
    return nodeLists.get(path);
  };
  const lineOf = (path, offset) => read(path).text.slice(0, offset).split('\n').length;
  const locOf = (path, offset) => ({ file: path, line: lineOf(path, offset), col: offset - read(path).text.lastIndexOf('\n', offset - 1) });

  /** A name from a page, a stack or a source map as a project file. */
  const resolveFile = (name) => {
    let path = String(name ?? '').split('?')[0];
    try { path = decodeURIComponent(path); } catch { /* keep it as it is */ }
    path = path.replace(/^about:\/\/React\/\w+\//, '');
    if (/^file:\/\//.test(path)) { try { path = fileURLToPath(path); } catch { return null; } }
    path = path.replace(/^(?:webpack-internal|webpack|turbopack|rsc):\/+(?:_N_E\/)?/, '').replace(/^\([\w-]+\)\//, '').replace(/^\[project\]\//, '')
      .replace(/^https?:\/\/[^/]+/, '').replace(/^\/@fs(?=\/)/, '').replace(/^\.\//, '');
    if (!path) return null;
    const tail = path.replace(/^\/+/, '');
    return (isAbsolute(path) ? read(path)?.file : null) ?? read(tail)?.file
      // The dev server may run in a folder of the project, so its /src is the project's apps/web/src.
      ?? changed?.files.find((f) => f.path.endsWith(`/${tail}`) && read(f.path))?.path ?? null;
  };

  /** 'http://…/App.tsx:25:21' as the place in the file somebody wrote. */
  const mapFrame = async (frame) => {
    const m = /^(.*?):(\d+):(\d+)$/.exec(frame);
    if (!m) return null;
    const [line, col] = [Number(m[2]), Number(m[3])];
    const map = await mapOf(m[1]);
    if (!map) {
      const file = /\.(?:html|m?js)$/i.test(m[1].split('?')[0]) || /\/$/.test(m[1]) ? resolveFile(/\/$/.test(m[1]) ? `${m[1]}index.html` : m[1]) : null;
      return file ? { file, line, col } : null;
    }
    const entry = map.findEntry(line - 1, col - 1);
    if (!entry?.originalSource) return null;
    const original = entry.originalSource;
    const file = resolveFile(original) ?? (/^[\w-]+:|^\//.test(original) ? null : resolveFile(m[1].split('?')[0].replace(/[^/]*$/, '') + original));
    return file ? { file, line: entry.originalLine + 1, col: entry.originalColumn + 1 } : null;
  };

  const firstFrame = async (frames) => {
    for (const frame of frames ?? []) {
      const at = await mapFrame(frame);
      if (at) return at;
    }
    return null;
  };

  /** Where in a page's own file an element is written, by id, text, class or its number among its kind. */
  const findIn = async (path, hint) => {
    const nodes = await nodesOf(path);
    const only = (list) => (list.length === 1 ? list[0] : null);
    const nth = (list, n, of) => (list.length && list.length === of ? list[n] : null);
    for (const h of [hint, ...(hint.up ?? [])]) {
      const tagged = nodes.filter((n) => n.tag.toLowerCase() === h.tag);
      const node = (h.id && only(nodes.filter((n) => n.id === h.id)))
        || (h.cls && nth(nodes.filter((n) => n.cls === h.cls), h.clsN, h.clsOf))
        || (h.text?.length >= 4 && only(tagged.filter((n) => squash(n.text).startsWith(h.text))))
        || nth(tagged, h.tagN, h.tagOf)
        || (h.cls && only(tagged.filter((n) => n.cls === h.cls)));
      if (node) return locOf(path, node.start);
    }
    return null;
  };

  /** The changed line that writes this element, when nothing on the page says where it is from. */
  const changedLine = (h) => {
    const marks = [
      h.id && new RegExp(`\\bid=["']${h.id.replace(/[^\w-]/g, '\\$&')}["']`),
      h.cls && new RegExp(`\\bclass(?:Name)?=["']${h.cls.replace(/[^\w\s-]/g, '\\$&')}["']`),
      h.text?.length >= 4 && { test: (line) => squash(line).includes(h.text) },
    ].filter(Boolean);
    for (const mark of marks) for (const f of changed?.files ?? []) {
      const lines = read(f.path)?.text.split('\n') ?? [];
      for (const [a, b] of f.lines) for (let n = a; n <= Math.min(b, lines.length); n++) {
        if (mark.test(lines[n - 1])) return { file: f.path, line: n, col: lines[n - 1].search(/\S/) + 1 };
      }
    }
    return null;
  };

  const locate = async (hint) => {
    const stamped = /^(.+?):(\d+)(?::(\d+))?$/.exec(hint.loc ?? '');
    const stampedFile = stamped && resolveFile(stamped[1]);
    if (stampedFile && Number(stamped[2]) >= 1) return { file: stampedFile, line: Number(stamped[2]), col: Number(stamped[3] ?? 1) };
    for (const d of hint.debug ?? []) {
      const file = resolveFile(d.file);
      if (!file) continue;
      if (d.line) return { file, line: d.line, col: d.col ?? 1 };
      return (await findIn(file, hint)) ?? { file, line: 1, col: 1 };
    }
    for (const stack of hint.stacks ?? []) {
      const at = await firstFrame(stack);
      if (at) return at;
    }
    const written = changedLine(hint);
    if (written) return { ...written, guessed: true };
    return hint.page && read(hint.page) ? findIn(hint.page, hint) : null;
  };

  const safely = (fn, otherwise) => async (...args) => { try { return await fn(...args); } catch { return otherwise; } };

  return {
    /** Selectors to try on the page: an element under one of them was restyled by this turn. */
    selectors: changed ? changedSelectors(changed.files, root) : [],
    pageFile: (path) => resolveFile(path),
    locate: safely(locate, null),
    firstFrame: safely(firstFrame, null),
    /** Did this turn cause a problem on this element? */
    mine: safely(async (hint, at) => {
      if (!changed || changed.fresh) return true;
      if (hint?.css) return true;
      if (!at) return Boolean(hint && changedLine(hint));
      if (at.guessed) return true;
      const file = changed.files.find((f) => f.path === at.file);
      if (!file) return false;
      if (file.status === 'A' || overlaps(file.lines, at.line, at.line)) return true;
      const text = read(at.file)?.text ?? '';
      const offset = text.split('\n').slice(0, at.line - 1).join('\n').length + (at.line > 1 ? 1 : 0) + at.col - 1;
      const node = (await nodesOf(at.file)).filter((n) => n.start <= offset && n.end > offset).pop();
      if (!node) return false;
      const lines = (from, to) => overlaps(file.lines, lineOf(at.file, from), lineOf(at.file, to));
      return lines(node.start, node.end) || Boolean(node.parent && lines(node.parent.start, node.parent.open));
    }, false),
    /** Did it cause an error with this stack or address? */
    names: (text) => !changed || changed.fresh || changed.files.some((f) => String(text).includes(f.path) || String(text).includes(`/${f.path.split('/').slice(-2).join('/')}`)),
    isChanged: (path) => Boolean(changed?.files.some((f) => f.path === path)),
  };
}
