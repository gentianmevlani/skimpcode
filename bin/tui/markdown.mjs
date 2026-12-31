/**
 * Truecolor terminal Markdown, syntax-highlighted fenced code blocks, and unified diff renderer.
 *
 * Converts assistant Markdown / tool diffs into fixed-width ANSI-styled rows ready for the TUI
 * framebuffer (or direct stdout printing in non-TUI subcommands).
 */
import {
  bg,
  blendHex,
  BOLD,
  DIM,
  fg,
  ITALIC,
  NO_BOLD,
  NO_ITALIC,
  RESET,
  truncateAnsi,
  UNDERLINE,
  visibleWidth,
  wrapPlainText,
} from './themes.mjs';

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'defer',
  'def', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn',
  'for', 'from', 'func', 'function', 'guard', 'if', 'impl', 'import', 'in', 'interface', 'let',
  'match', 'new', 'nil', 'None', 'null', 'package', 'private', 'pub', 'public', 'raise', 'readonly',
  'return', 'self', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
  'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
]);

export function highlightCodeLine(rawLine, lang, theme, codeBg) {
  const line = String(rawLine ?? '');
  const lowerLang = String(lang || '').toLowerCase();

  // Unified diff coloring inside ```diff blocks or auto-detected diff lines
  if (lowerLang === 'diff' || lowerLang === 'patch') {
    if (line.startsWith('+++') || line.startsWith('---')) {
      return `${bg(codeBg)}${fg(theme.textMuted)}${BOLD}${line}${RESET}`;
    }
    if (line.startsWith('@@')) {
      return `${bg(codeBg)}${fg(theme.secondary)}${line}${RESET}`;
    }
    if (line.startsWith('+')) {
      return `${bg(theme.diffAddBg)}${fg(theme.diffAddFg)}${line}${RESET}`;
    }
    if (line.startsWith('-')) {
      return `${bg(theme.diffDelBg)}${fg(theme.diffDelFg)}${line}${RESET}`;
    }
    return `${bg(codeBg)}${fg(theme.textMuted)}${line}${RESET}`;
  }

  // Lightweight zero-dep token highlighter for JS/TS/Py/Rust/Go/Swift/Bash/JSON
  const tokens = [];
  let i = 0;
  while (i < line.length) {
    // Line comments (`//` or `#` for python/sh/yaml)
    if (
      (line[i] === '/' && line[i + 1] === '/') ||
      (line[i] === '#' && ['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml'].includes(lowerLang))
    ) {
      tokens.push(`${fg(theme.textDim)}${ITALIC}${line.slice(i)}${NO_ITALIC}`);
      break;
    }
    // Block comments, and the ` * ` lines inside one
    if ((line[i] === '/' && line[i + 1] === '*') || (line[i] === '*' && /^\s*\*(?:\s|\/|$)/.test(line) && !line.slice(0, i).trim())) {
      const close = line.indexOf('*/', i);
      const end = close < 0 ? line.length : close + 2;
      tokens.push(`${fg(theme.textDim)}${ITALIC}${line.slice(i, end)}${NO_ITALIC}`);
      i = end;
      continue;
    }
    // Strings
    if (line[i] === '"' || line[i] === "'" || line[i] === '`') {
      const q = line[i];
      let j = i + 1;
      while (j < line.length && line[j] !== q) {
        if (line[j] === '\\' && j + 1 < line.length) j += 2;
        else j += 1;
      }
      if (j < line.length) j += 1;
      tokens.push(`${fg(theme.accent)}${line.slice(i, j)}`);
      i = j;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(line[i]) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      let j = i;
      while (j < line.length && /[0-9a-fA-FxX._]/.test(line[j])) j += 1;
      tokens.push(`${fg(theme.warning)}${line.slice(i, j)}`);
      i = j;
      continue;
    }
    // Identifiers / keywords / PascalCase types
    if (/[A-Za-z_$]/.test(line[i])) {
      let j = i;
      while (j < line.length && /[A-Za-z0-9_$-]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (CODE_KEYWORDS.has(word)) {
        tokens.push(`${fg(theme.secondary)}${BOLD}${word}${NO_BOLD}`);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        tokens.push(`${fg(theme.warning)}${word}`);
      } else if (line[j] === '(') {
        tokens.push(`${fg(theme.primary)}${word}`);
      } else {
        tokens.push(`${fg(theme.text)}${word}`);
      }
      i = j;
      continue;
    }
    // Punctuation
    let j = i;
    while (j < line.length && !/[A-Za-z0-9_$"''`#]/.test(line[j]) && !(line[j] === '/' && (line[j + 1] === '/' || line[j + 1] === '*'))) {
      j += 1;
    }
    if (j === i) j += 1;
    tokens.push(`${fg(theme.textMuted)}${line.slice(i, j)}`);
    i = j;
  }

  return `${bg(codeBg)}${tokens.join('')}${RESET}`;
}

/** Formats inline Markdown spans (`code`, **bold**, *italic*, [label](url)) on a base surface bg. */
export function renderInlineMarkdown(text, theme, surfaceBg) {
  const s = String(text ?? '');
  const codeChipBg = blendHex(theme.bgPanel, theme.bgHighlight, 0.55);
  let out = `${bg(surfaceBg)}${fg(theme.text)}`;
  let i = 0;

  while (i < s.length) {
    // Inline `code`
    if (s[i] === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i + 1) {
        const inner = s.slice(i + 1, end);
        out += `${bg(codeChipBg)}${fg(theme.primary)} ${inner} ${bg(surfaceBg)}${fg(theme.text)}`;
        i = end + 1;
        continue;
      }
    }
    // Bold **text**
    if (s[i] === '*' && s[i + 1] === '*') {
      const end = s.indexOf('**', i + 2);
      if (end > i + 2) {
        out += `${BOLD}${fg(theme.logoBright)}${s.slice(i + 2, end)}${NO_BOLD}${fg(theme.text)}`;
        i = end + 2;
        continue;
      }
    }
    // Link [text](url)
    if (s[i] === '[') {
      const mid = s.indexOf('](', i + 1);
      const end = mid > 0 ? s.indexOf(')', mid + 2) : -1;
      if (mid > i + 1 && end > mid + 2) {
        const label = s.slice(i + 1, mid);
        out += `${fg(theme.primary)}${UNDERLINE}${label}\x1b[24m${fg(theme.text)}`;
        i = end + 1;
        continue;
      }
    }
    // File mention @path/to/file
    if (s[i] === '@' && (i === 0 || /\s/.test(s[i - 1]))) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9._/\\-]/.test(s[j])) j += 1;
      if (j > i + 1) {
        out += `${bg(codeChipBg)}${fg(theme.accent)}${s.slice(i, j)}${bg(surfaceBg)}${fg(theme.text)}`;
        i = j;
        continue;
      }
    }
    // Italic *text*
    if (s[i] === '*' && s[i + 1] !== ' ') {
      const end = s.indexOf('*', i + 1);
      if (end > i + 1 && s[end - 1] !== ' ') {
        out += `${ITALIC}${fg(theme.textMuted)}${s.slice(i + 1, end)}${NO_ITALIC}${fg(theme.text)}`;
        i = end + 1;
        continue;
      }
    }
    out += s[i];
    i += 1;
  }

  return `${out}${RESET}`;
}

const FENCE_RE = /^\s*(`{3,})([A-Za-z0-9_+-]*)\s*$/;
/** A block closes at a bare fence at least as long as the one that opened it, so a diff can contain shorter ones. */
const closesFence = (match, ticks) => !match[2] && match[1].length >= ticks;

/** The text of each fenced code block, in the order `renderMarkdownLines` draws them. */
export function codeBlocks(markdown) {
  const blocks = [];
  let open = null;
  let ticks = 0;
  for (const line of String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const fence = line.match(FENCE_RE);
    if (!open && fence) {
      open = [];
      ticks = fence[1].length;
    } else if (open && fence && closesFence(fence, ticks)) {
      blocks.push(open.join('\n'));
      open = null;
    } else open?.push(line);
  }
  if (open) blocks.push(open.join('\n'));
  return blocks;
}

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const COLUMN_GAP = 3;
const MIN_COLUMN = 4;
const BAR_WIDTH = 16;
const AMOUNT = /^[~≈]?\s*([$€£]?)([\d,]*\.?\d+)\s*(%|[×x]|[A-Za-zµ][\w/]{0,7}|\/\s?\d+)?$/;
/** Numbers that name a thing or a place. A bar for "line 480" would say nothing. */
const NOT_AMOUNTS = /^(#|id|no\.?|number|line|port|year|date|pr|issue|ticket|version|step|rank|place|status|code|exit|page)$/i;

const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
const plainCell = (cell) => cell.replace(/[*`]/g, '');

/** The numbers in a column when they are amounts of one kind that can be compared by length, else null. */
function columnAmounts(name, cells) {
  const found = cells.map((cell) => plainCell(cell).trim().match(AMOUNT));
  if (cells.length < 2 || NOT_AMOUNTS.test(plainCell(name).trim()) || found.some((m) => !m)) return null;
  if (new Set(found.map((m) => m[1] + (m[3] || ''))).size > 1) return null;
  const values = found.map((m) => Number(m[2].replace(/,/g, '')));
  const counting = values.every((v, i) => v === values[0] + i);
  return counting || Math.max(...values) === Math.min(...values) ? null : values;
}

/** Draws the table that starts at `lines[at]`, or returns null when there is none or it cannot fit. */
function renderTable(lines, at, width, theme, surfaceBg) {
  if (!lines[at].includes('|') || !lines[at + 1]?.includes('|') || !TABLE_RULE.test(lines[at + 1])) return null;
  const head = tableCells(lines[at]);
  const marks = tableCells(lines[at + 1]);
  if (head.length !== marks.length) return null;
  let next = at + 2;
  const body = [];
  for (; lines[next]?.includes('|') && !FENCE_RE.test(lines[next]); next += 1) {
    const cells = tableCells(lines[next]);
    body.push(head.map((_, c) => cells[c] || ''));
  }

  const inline = (cell) => renderInlineMarkdown(cell, theme, surfaceBg);
  const room = width - COLUMN_GAP * (head.length - 1);
  const natural = head.map((name, c) => Math.max(1, visibleWidth(plainCell(name)), ...body.map((row) => visibleWidth(inline(row[c])))));
  const total = (cap) => natural.reduce((sum, w) => sum + Math.min(w, cap), 0);
  let cap = Math.max(...natural);
  while (cap > MIN_COLUMN && total(cap) > room) cap -= 1;
  if (total(cap) > room) return null;
  const widths = natural.map((w) => Math.min(w, cap));

  const amounts = head.map((name, c) => columnAmounts(name, body.map((row) => row[c])));
  const barW = Math.min(BAR_WIDTH, Math.floor((room - total(cap)) / Math.max(1, amounts.filter(Boolean).length)) - 1);
  const bars = barW >= 6 ? amounts : [];
  const bar = (c, r) => {
    const eighths = Math.round((bars[c][r] / Math.max(...bars[c])) * barW * 8);
    const text = '█'.repeat(eighths >> 3) + ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'][eighths % 8];
    return ` ${fg(theme.primary)}${text}${' '.repeat(barW - text.length)}`;
  };

  /** A cell in as many lines as it needs. Inline code is drawn wider than it is written, so this may take a few tries. */
  const fitted = (cell, w) => {
    for (let wrapAt = w; wrapAt >= MIN_COLUMN; wrapAt -= 1) {
      const parts = wrapPlainText(cell, wrapAt).map(inline);
      if (parts.every((part) => visibleWidth(part) <= w)) return parts;
    }
    return [truncateAnsi(inline(cell), w)];
  };
  const draw = (cells, r = -1) => {
    const tall = Math.max(...cells.map((parts) => parts.length));
    return Array.from({ length: tall }, (_, y) => {
      const columns = cells.map((parts, c) => {
        const part = parts[y] || '';
        const pad = ' '.repeat(Math.max(0, widths[c] - visibleWidth(part)));
        const toRight = marks[c].endsWith(':') || (amounts[c] && !marks[c].startsWith(':'));
        const tail = !bars[c] ? '' : r >= 0 && y === 0 ? bar(c, r) : ' '.repeat(barW + 1);
        return `${bg(surfaceBg)}${toRight ? pad : ''}${part}${bg(surfaceBg)}${toRight ? '' : pad}${tail}`;
      });
      return `${columns.join(' '.repeat(COLUMN_GAP))}${RESET}`;
    });
  };

  const rows = body.map((row) => row.map((cell, c) => fitted(cell, widths[c])));
  const full = total(cap) + COLUMN_GAP * (head.length - 1) + bars.filter(Boolean).length * (barW + 1);
  const rule = (color) => `${bg(surfaceBg)}${fg(color)}${'─'.repeat(full)}${RESET}`;
  const loose = rows.some((row) => row.some((parts) => parts.length > 1));
  const title = (name, c) => wrapPlainText(plainCell(name), widths[c]).map((part) => `${fg(theme.logoBright)}${BOLD}${part}${NO_BOLD}`);
  return {
    next,
    rows: [
      ...draw(head.map(title)),
      rule(theme.border),
      ...rows.flatMap((row, r) => [...(loose && r ? [rule(theme.codeBg)] : []), ...draw(row, r)]),
    ],
  };
}

/**
 * Renders Markdown text into an array of styled lines fitted to `maxWidth`.
 * `codeButton(n)` can return a styled button to draw on the top edge of code block `n`.
 */
export function renderMarkdownLines(markdown, maxWidth, theme, surfaceBg, codeButton = null) {
  const width = Math.max(16, maxWidth);
  const rawLines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceLang = '';
  let fenceTicks = 0;
  let codeLines = [];
  let codeIndex = 0;

  const flushCodeBlock = () => {
    const innerW = Math.max(10, width - 3);
    const label = fenceLang ? ` ${fenceLang} ` : ' code ';
    const button = codeButton?.(codeIndex) || '';
    codeIndex += 1;
    const barLen = Math.max(2, width - visibleWidth(label) - visibleWidth(button) - 2);
    out.push(
      `${bg(theme.codeBg)}${fg(theme.border)}╭${fg(theme.textMuted)}${BOLD}${label}${NO_BOLD}${fg(theme.border)}${'─'.repeat(barLen)}${button}${bg(theme.codeBg)}${fg(theme.border)}╮${RESET}`,
    );
    for (const rawCode of codeLines) {
      const expanded = rawCode.replace(/\t/g, '  ');
      const chunks = expanded.length <= innerW ? [expanded] : wrapPlainText(expanded, innerW);
      for (const chunk of chunks) {
        const isDiffAdd = (fenceLang === 'diff' || fenceLang === 'patch') && chunk.startsWith('+');
        const isDiffDel = (fenceLang === 'diff' || fenceLang === 'patch') && chunk.startsWith('-');
        const lineBg = isDiffAdd ? theme.diffAddBg : isDiffDel ? theme.diffDelBg : theme.codeBg;
        const colored = highlightCodeLine(chunk, fenceLang, theme, lineBg);
        const pad = Math.max(0, innerW - visibleWidth(chunk));
        out.push(
          `${bg(theme.codeBg)}${fg(theme.border)}│${bg(lineBg)} ${colored}${bg(lineBg)}${' '.repeat(pad)}${bg(theme.codeBg)}${fg(theme.border)}│${RESET}`,
        );
      }
    }
    out.push(`${bg(theme.codeBg)}${fg(theme.border)}╰${'─'.repeat(Math.max(2, width - 2))}╯${RESET}`);
    codeLines = [];
  };

  for (let n = 0; n < rawLines.length; n += 1) {
    const line = rawLines[n];
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch && (!inFence || closesFence(fenceMatch, fenceTicks))) {
      if (!inFence) {
        inFence = true;
        fenceLang = fenceMatch[2];
        fenceTicks = fenceMatch[1].length;
        codeLines = [];
      } else {
        inFence = false;
        flushCodeBlock();
        fenceLang = '';
      }
      continue;
    }

    if (inFence) {
      codeLines.push(line);
      continue;
    }

    if (!line.trim()) {
      out.push('');
      continue;
    }

    const table = renderTable(rawLines, n, width, theme, surfaceBg);
    if (table) {
      out.push(...table.rows);
      n = table.next - 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push(`${bg(surfaceBg)}${fg(theme.border)}${'─'.repeat(width)}${RESET}`);
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const color = level === 1 ? theme.primary : level === 2 ? theme.logoBright : theme.secondary;
      const wrapped = wrapPlainText(hMatch[2].trim(), width - 2);
      for (const wLine of wrapped) {
        const prefix = level === 1 ? '▎ ' : level === 2 ? '• ' : '  ';
        out.push(`${bg(surfaceBg)}${fg(color)}${BOLD}${prefix}${wLine}${RESET}`);
      }
      continue;
    }

    // Blockquote
    const qMatch = line.match(/^\s*>\s?(.*)$/);
    if (qMatch) {
      const wrapped = wrapPlainText(qMatch[1], width - 3);
      for (const wLine of wrapped) {
        out.push(`${bg(surfaceBg)}${fg(theme.secondary)}┃ ${ITALIC}${fg(theme.textMuted)}${wLine}${RESET}`);
      }
      continue;
    }

    // Unordered list item
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (ulMatch) {
      const indent = Math.min(6, ulMatch[1].length);
      const wrapped = wrapPlainText(ulMatch[2], width - indent - 2);
      wrapped.forEach((wLine, idx) => {
        const lead = idx === 0 ? `${' '.repeat(indent)}${fg(theme.primary)}• ` : ' '.repeat(indent + 2);
        out.push(`${bg(surfaceBg)}${lead}${renderInlineMarkdown(wLine, theme, surfaceBg)}`);
      });
      continue;
    }

    // Ordered list item
    const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (olMatch) {
      const indent = Math.min(6, olMatch[1].length);
      const numStr = `${olMatch[2]}. `;
      const wrapped = wrapPlainText(olMatch[3], width - indent - numStr.length);
      wrapped.forEach((wLine, idx) => {
        const lead = idx === 0 ? `${' '.repeat(indent)}${fg(theme.primary)}${numStr}` : ' '.repeat(indent + numStr.length);
        out.push(`${bg(surfaceBg)}${lead}${renderInlineMarkdown(wLine, theme, surfaceBg)}`);
      });
      continue;
    }

    // Standalone diff lines (e.g. from /review or tool outputs)
    if (line.startsWith('@@ ') && line.includes(' @@')) {
      out.push(`${bg(theme.codeBg)}${fg(theme.secondary)}${truncateAnsi(line, width)}${RESET}`);
      continue;
    }

    // Regular paragraph
    const wrapped = wrapPlainText(line, width);
    for (const wLine of wrapped) {
      out.push(renderInlineMarkdown(wLine, theme, surfaceBg));
    }
  }

  // Handle still-streaming unclosed code block cleanly!
  if (inFence) {
    flushCodeBlock();
  }

  return out.length ? out : [`${bg(surfaceBg)}${fg(theme.textDim)}${DIM}…${RESET}`];
}
