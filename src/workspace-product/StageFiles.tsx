import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronRight, FileCode2 } from 'lucide-react';

/* -------------------------------------------------------------------------------------------------
 * Files pane parts: a repository tree and a read-only, line-numbered code view with a small
 * monochrome highlighter (TS/JS, JSON, Markdown). Tokenizer adapted from the AI Code Editor sample.
 * -----------------------------------------------------------------------------------------------*/

type Lang = 'ts' | 'json' | 'md' | 'txt';
type Tok = { readonly t: string; readonly c: string };

const langOf = (path: string): Lang =>
  /\.[cm]?[jt]sx?$/.test(path) ? 'ts' : /\.json$/.test(path) ? 'json' : /\.mdx?$/.test(path) ? 'md' : 'txt';

const KW = new Set(
  'import export from default function return const let var if else for while await async type interface new throw try catch finally of in as typeof extends class true false null undefined this void'.split(
    ' ',
  ),
);
const RE_TS =
  /(\/\/.*$)|(\/\*.*?(?:\*\/|$))|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(<\/?[A-Za-z][\w.]*|\/?>)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|(\s+)|([^\sA-Za-z_$\d])/g;

function tokenize(lines: readonly string[], lang: Lang): Tok[][] {
  let block = false;
  return lines.map((line) => {
    if (lang === 'md') {
      if (/^#{1,6}\s/.test(line)) return [{ t: line, c: 'h' }];
      return line
        .split(/(`[^`]*`)/)
        .filter(Boolean)
        .map((s) => ({ t: s, c: s.startsWith('`') ? 's' : '' }));
    }
    if (lang === 'json') {
      const out: Tok[] = [];
      const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?\b|true|false|null)|(\s+)|(.)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        if (m[1]) {
          out.push({ t: m[1], c: m[2] ? 'a' : 's' });
          if (m[2]) out.push({ t: m[2], c: 'p' });
        } else if (m[3]) out.push({ t: m[3], c: 'n' });
        else out.push({ t: m[0], c: m[5] ? 'p' : '' });
      }
      return out;
    }
    if (lang !== 'ts') return [{ t: line, c: '' }];
    const out: Tok[] = [];
    let rest = line;
    if (block) {
      const end = line.indexOf('*/');
      if (end < 0) return [{ t: line, c: 'c' }];
      out.push({ t: line.slice(0, end + 2), c: 'c' });
      rest = line.slice(end + 2);
      block = false;
    }
    RE_TS.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RE_TS.exec(rest))) {
      const s = m[0];
      if (!s) {
        RE_TS.lastIndex++;
        continue;
      }
      if (m[1]) out.push({ t: s, c: 'c' });
      else if (m[2]) {
        out.push({ t: s, c: 'c' });
        if (!s.endsWith('*/') || s.length < 4) block = true;
      } else if (m[3]) out.push({ t: s, c: 's' });
      else if (m[4]) {
        const lt = /^(<\/?)(.+)$/.exec(s);
        if (lt) out.push({ t: lt[1]!, c: 'p' }, { t: lt[2]!, c: /^[A-Z]/.test(lt[2]!) ? 'y' : 'g' });
        else out.push({ t: s, c: 'p' });
      } else if (m[5]) out.push({ t: s, c: 'n' });
      else if (m[6]) {
        const after = rest.slice(m.index + s.length);
        const before = rest.slice(0, m.index);
        out.push({
          t: s,
          c: KW.has(s)
            ? 'k'
            : /^\s*\(/.test(after)
              ? 'f'
              : /^=["{]/.test(after) && /\s$/.test(before)
                ? 'a'
                : /^[A-Z]/.test(s)
                  ? 'y'
                  : /\.$/.test(before)
                    ? 'o'
                    : '',
        });
      } else if (m[8]) out.push({ t: s, c: 'p' });
      else out.push({ t: s, c: '' });
    }
    return out;
  });
}

export function CodeView({
  path,
  content,
  targetLine,
}: {
  readonly path: string;
  readonly content: string;
  readonly targetLine?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // ponytail: renders every line; virtualize if multi-thousand-line files become common
  const lines = useMemo(() => tokenize(content.split('\n'), langOf(path)), [content, path]);

  useEffect(() => {
    ref.current?.querySelector('.is-target')?.scrollIntoView({ block: 'center' });
  }, [targetLine, content]);

  return (
    <div ref={ref} className="islx-code selectable" role="region" aria-label={`${path} contents`} tabIndex={0}>
      {lines.map((toks, i) => (
        <div key={i} className={`islx-code__line${targetLine === i + 1 ? ' is-target' : ''}`}>
          <span className="islx-code__ln" aria-hidden="true">
            {i + 1}
          </span>
          <span className="islx-code__src">
            {toks.map((tok, j) =>
              tok.c ? (
                <span key={j} className={`tk-${tok.c}`}>
                  {tok.t}
                </span>
              ) : (
                tok.t
              ),
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

type TreeNode = { readonly name: string; readonly path: string; readonly dir: boolean; readonly kids: TreeNode[] };

function buildTree(paths: readonly string[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, kids: [] };
  for (const p of paths) {
    const parts = p.split('/');
    let node = root;
    parts.forEach((part, i) => {
      const dir = i < parts.length - 1;
      let kid = node.kids.find((k) => k.name === part && k.dir === dir);
      if (!kid) {
        kid = { name: part, path: parts.slice(0, i + 1).join('/'), dir, kids: [] };
        node.kids.push(kid);
      }
      node = kid;
    });
  }
  const sort = (n: TreeNode) => {
    n.kids.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    n.kids.forEach(sort);
  };
  sort(root);
  return root;
}

const STATUS_LABEL: Readonly<Record<string, string>> = { M: 'Modified', A: 'Added', D: 'Deleted' };

export function FileExplorer({
  title,
  files,
  activePath,
  changes,
  onOpen,
  onMention,
}: {
  readonly title: string;
  readonly files: readonly string[];
  readonly activePath: string | null;
  /** Path -> M / A / D, from committed checkpoints. */
  readonly changes: ReadonlyMap<string, string>;
  readonly onOpen: (path: string) => void;
  readonly onMention: (path: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const q = filter.trim().toLowerCase();
  const tree = useMemo(() => buildTree(q ? files.filter((f) => f.toLowerCase().includes(q)) : files), [files, q]);

  const rows = (node: TreeNode, depth: number): ReactNode[] =>
    node.kids.flatMap((k) => {
      const open = k.dir && (q.length > 0 || !collapsed[k.path]);
      const status = k.dir ? undefined : changes.get(k.path);
      const active = !k.dir && k.path === activePath;
      const row = (
        <div
          key={k.path}
          className={`islx-explorer__row${active ? ' is-active' : ''}`}
          style={{ '--depth': depth } as CSSProperties}
        >
          <button
            type="button"
            className="islx-explorer__item"
            title={k.path}
            aria-expanded={k.dir ? open : undefined}
            aria-current={active ? 'true' : undefined}
            onClick={() => (k.dir ? setCollapsed((prev) => ({ ...prev, [k.path]: !prev[k.path] })) : onOpen(k.path))}
          >
            {k.dir ? (
              <ChevronRight className="islx-explorer__chev" size={12} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <FileCode2 size={12} strokeWidth={1.7} aria-hidden="true" />
            )}
            <span className="islx-explorer__name">{k.name}</span>
            {status ? (
              <span className={`islx-explorer__status is-${status}`} title={STATUS_LABEL[status]}>
                {status}
              </span>
            ) : null}
          </button>
          {k.dir ? null : (
            <button
              type="button"
              className="islx-explorer__at"
              aria-label={`Mention ${k.path}`}
              title="Mention"
              onClick={() => onMention(k.path)}
            >
              @
            </button>
          )}
        </div>
      );
      return open ? [row, ...rows(k, depth + 1)] : [row];
    });

  const list = rows(tree, 0);
  return (
    <nav className="islx-explorer" aria-label="Files">
      <div className="islx-explorer__head">
        <span title={title}>{title}</span>
        <span className="islx-ws-tabular">{files.length}</span>
      </div>
      <input
        type="search"
        className="islx-explorer__filter"
        placeholder="Filter"
        aria-label="Filter files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="islx-explorer__tree">
        {list.length > 0 ? list : <p className="islx-explorer__empty">No matches</p>}
      </div>
    </nav>
  );
}
