/**
 * The screens that take over the chat: reviewing changes (`/diff`), racing agents (`/race`) and the timeline of a
 * reply (`/timeline`). `state.view` holds the open one; app.mjs changes it, and this file only reads it and draws.
 */
import { extname } from 'node:path';
import {
  bg,
  blendHex,
  BOLD,
  button,
  cleanText,
  charDisplayWidth,
  fg,
  fillRow,
  fmtElapsed,
  fmtTokens,
  hit,
  ITALIC,
  lrRow,
  maskSecrets,
  NO_BOLD,
  NO_ITALIC,
  plural,
  PROVIDER_NAMES,
  RESET,
  sliceAnsi,
  stripAnsi,
  tintAnsi,
  truncateAnsi,
  visibleWidth,
  wrapPlainText,
} from './themes.mjs';
import { highlightCodeLine } from './markdown.mjs';

export const TOOL_VERBS = { Bash: 'Run', Glob: 'Find', Grep: 'Search', WebFetch: 'Open', WebSearch: 'Search the web for' };
const MAX_LINE = 2000; // the rest of a longer line, in a minified file for example, is not drawn

/* ---------------- Small Pieces ---------------- */

const BAR_DOTS = [
  [0x40, 0x04, 0x02, 0x01],
  [0x80, 0x20, 0x10, 0x08],
];

/** Recent work as a skyline `height` rows tall, newest at the right: two samples to a character. Flat means waiting. */
export function skyline(samples, width, height) {
  const recent = samples.slice(-width * 2);
  const most = Math.max(40, ...recent);
  const cells = [...Array(width * 2 - recent.length).fill(0), ...recent.map((n) => n === null ? 0 : 1 + Math.round((4 * height - 1) * Math.sqrt(n / most)))];
  return Array.from({ length: height }, (_, row) => {
    const floor = (height - 1 - row) * 4;
    let out = '';
    for (let i = 0; i < cells.length; i += 2) {
      let dots = 0;
      for (const side of [0, 1]) for (let y = 0; y < Math.min(4, cells[i + side] - floor); y += 1) dots |= BAR_DOTS[side][y];
      out += dots ? String.fromCharCode(0x2800 + dots) : ' ';
    }
    return out;
  });
}

export const activityRidge = (samples, width) => skyline(samples, width, 1)[0];

/** `samples` from the start, spread so that `span` of them fill a skyline of `width`. What has not happened yet is null. */
function alongTime(samples, span, width) {
  const each = span / (width * 2);
  return Array.from({ length: width * 2 }, (_, i) => {
    const from = Math.floor(i * each);
    return from < samples.length ? Math.max(...samples.slice(from, Math.max(from + 1, Math.floor((i + 1) * each)))) : null;
  });
}

/* ---------------- Light ---------------- */

/** Nothing moves with /motion off, over SSH, when the Mac asks for less motion, or while another window is in front. */
export const canMove = (state) => Boolean(state.motion) && state.focused !== false;

export const ENTER_MS = 240;
export const FINISH_MS = 700;
export const TIMELINE_MS = 800;

/** A screen or menu opening: a line of light runs down it, and rows it has not reached are dark. Changes colors only. */
export function reveal(lines, at, theme) {
  const age = at ? Date.now() - at : Infinity;
  if (age >= ENTER_MS) return lines;
  const front = (age / ENTER_MS) * (lines.length + 6);
  return lines.map((line, r) => {
    const passed = front - r;
    return passed <= 0 ? tintAnsi(line, theme.bg, 0.8) : tintAnsi(line, theme.primary, 0.35 * (1 - Math.min(1, passed / 6)));
  });
}

/** Light that runs once down something that just finished. */
export function sweep(lines, at, color) {
  const age = at ? Date.now() - at : Infinity;
  if (age >= FINISH_MS) return lines;
  const shown = Math.min(lines.length, 48);
  const front = (age / FINISH_MS) * (shown + 8) - 4;
  return lines.map((line, r) => tintAnsi(line, color, 0.6 * (1 - Math.min(1, Math.abs(r - (lines.length - shown) - front) / 4)), '38'));
}

/** Columns up to the last character that is not a space or part of a box. */
const writtenWidth = (line) => visibleWidth(stripAnsi(line).replace(/[\s\u2500-\u257f]+$/, ''));

/** Text that is still being written: the newest letters are bright, and settle as more come. */
export function glowTail(lines, theme) {
  const last = lines.findLastIndex(writtenWidth);
  return lines.map((line, i) => (i === last ? glowEnd(line, writtenWidth(line), theme) : line));
}

function glowEnd(line, end, theme) {
  let out = sliceAnsi(line, 0, Math.max(0, end - 24));
  for (let from = Math.max(0, end - 24); from < end; from += 4) out += tintAnsi(sliceAnsi(line, from, Math.min(end, from + 4)), theme.primary, 1 - (end - from - 1) / 26, '38');
  return `${out}${sliceAnsi(line, end, Infinity)}${RESET}`;
}

/** Text with light passing over it, for something that is running now. */
export function shimmer(text, theme, now = Date.now()) {
  const at = ((now / 60) % (text.length + 16)) - 8;
  let ink = '';
  return [...text].map((ch, i) => {
    const next = fg(blendHex(theme.logoBright, theme.textDim, Math.min(1, Math.round(Math.abs(i - at)) / 5)));
    const out = next === ink ? ch : `${next}${ch}`;
    ink = next;
    return out;
  }).join('');
}

function screen({ title, detail = '', buttons, body, keys, W, theme }) {
  const surface = theme.bgElevated;
  const right = [...buttons, ['✕ Close', 'vkey:escape']].map(([label, action, color]) => button(label, action, theme, surface, color || theme.textMuted)).join(' ');
  let hints = ' ';
  for (const [name, label, key] of keys) {
    const hint = `${hints === ' ' ? '' : '   '}${hit(key ? `vkey:${key}` : 'noop', `${fg(theme.primary)}${name}${name && ' '}${fg(theme.textMuted)}${label}`)}`;
    if (visibleWidth(hints) + visibleWidth(hint) > W) break; // the most useful ones come first
    hints += hint;
  }
  return [
    lrRow(` ${fg(theme.primary)}${BOLD}${title}${NO_BOLD}  ${detail}`, `${right} `, W, surface),
    ...body,
    fillRow(hints, W, theme.bgPanel),
  ];
}

/* ---------------- Changes ---------------- */

function diffPath(raw) {
  let name = raw.replace(/\t.*$/, '');
  if (name.startsWith('"')) {
    try { name = JSON.parse(name); } catch {}
  }
  return name === '/dev/null' ? '' : name.replace(/^[ab]\//, '');
}

/** Marks what differs between a removed line and the one that replaced it, when enough of them is the same. */
function markChanges(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type !== 'del') continue;
    let adds = i;
    while (lines[adds]?.type === 'del') adds += 1;
    const count = adds - i;
    for (let n = 0; n < count && lines[adds + n]?.type === 'add'; n += 1) {
      const [a, b] = [lines[i + n], lines[adds + n]];
      const most = Math.min(a.text.length, b.text.length);
      let start = 0;
      while (start < most && a.text[start] === b.text[start]) start += 1;
      let end = 0;
      while (end < most - start && a.text.at(-1 - end) === b.text.at(-1 - end)) end += 1;
      if ((start + end) * 3 < Math.max(a.text.length, b.text.length)) continue;
      for (const line of [a, b]) if (line.text.length - end > start) line.mark = [start, line.text.length - end];
    }
    i = adds - 1;
  }
}

/**
 * Reads a git diff, plus the plain `+` listing `collectReviewDiff` adds for files git does not know yet.
 * `head` starts a patch of one change (see `changePatch`). It is empty for those new files.
 */
export function parseDiff(diff, { showSecrets = false } = {}) {
  const readable = showSecrets ? cleanText : (text) => maskSecrets(cleanText(text));
  const files = [];
  let file = null;
  let hunk = null;
  let from = '';
  let left = 0; // lines this change still has to come, so a removed "-- text" is not read as a header
  let right = 0;
  let oldNo = 0;
  let newNo = 0;
  const open = (path = '') => {
    file = { path, added: 0, removed: 0, isNew: false, hunks: [] };
    hunk = null;
    files.push(file);
  };
  const add = (raw) => {
    const type = raw[0] === '+' ? 'add' : raw[0] === '-' ? 'del' : 'ctx';
    const line = { type, raw, oldNo: type === 'add' ? null : oldNo, newNo: type === 'del' ? null : newNo, text: readable(raw.slice(1, MAX_LINE)) };
    hunk.lines.push(line);
    if (type !== 'add') { oldNo += 1; left -= 1; }
    if (type !== 'del') { newNo += 1; right -= 1; }
    if (type === 'add') file.added += 1;
    if (type === 'del') file.removed += 1;
  };

  const lines = String(diff ?? '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (hunk?.lines.length && raw[0] === '\\') hunk.lines.at(-1).raw += `\n${raw}`; // no newline at the end
    else if (hunk && (left > 0 || right > 0)) add(raw);
    else if (hunk?.listing && raw[0] === '+') add(raw);
    else if (raw.startsWith('diff --git ')) open(raw.match(/ b\/(.*)$/)?.[1] || '');
    else if (raw.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const to = lines[i + 1];
      const isListing = !lines[i + 2]?.startsWith('@@ -');
      if (isListing) open();
      file.path = diffPath(to.slice(4)) || diffPath(raw.slice(4));
      file.isNew = !diffPath(raw.slice(4));
      from = `${raw}\n${to}\n`;
      if (isListing) {
        hunk = { title: 'New file', head: '', listing: true, lines: [] };
        newNo = 1;
        file.hunks.push(hunk);
      }
      i += 1;
    } else {
      const m = raw.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
      if (!m || !file) continue;
      [oldNo, left, newNo, right] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3]), Number(m[4] ?? 1)];
      hunk = { title: cleanText(m[5]), head: `${from}${raw}\n`, lines: [] };
      file.hunks.push(hunk);
    }
  }
  for (const f of files) for (const h of f.hunks) markChanges(h.lines);
  return files;
}

/**
 * One change as a patch for `git apply`, or only the lines `picked(line, index)` says yes to. The others are written as
 * they are on disk now, so undoing leaves them alone. Empty for a file git does not know yet.
 */
export function changePatch(file, index, picked = () => true) {
  const { head, lines } = file.hunks[index];
  if (!head) return '';
  const whole = file.isNew || head.includes('\n+++ /dev/null'); // a file is made or deleted in one piece
  const kept = lines.flatMap((line, i) => {
    if (whole || line.type === 'ctx' || picked(line, i)) return [line.raw];
    return line.type === 'add' ? [` ${line.raw.slice(1)}`] : [];
  });
  return `${head}${kept.join('\n')}\n`;
}

/**
 * The lines `x` takes back: the ones selected, the run of changed lines around the one pointed at, or on a heading all
 * of that change. Null when nothing there has changed.
 */
export function pickedLines(file, line, anchor = line) {
  const rows = changeRows(file);
  const isChange = (row) => row?.type === 'add' || row?.type === 'del';
  const { hunk, type } = rows[line];
  const start = rows.findIndex((row) => row.type === 'hunk' && row.hunk === hunk) + 1;
  let [first, last] = [Math.min(line, anchor), Math.max(line, anchor)];
  if (type === 'hunk' && first === last) [first, last] = [start, start + file.hunks[hunk].lines.length - 1];
  else if (first === last && isChange(rows[line])) {
    while (isChange(rows[first - 1])) first -= 1;
    while (isChange(rows[last + 1])) last += 1;
  }
  if (!rows.slice(first, last + 1).some((row) => row.hunk === hunk && isChange(row))) return null;
  return { hunk, first, last, picked: (_, i) => start + i >= first && start + i <= last };
}

/** Everything the review screen can point at in one file: a heading for each change, then its lines. */
export function changeRows(file) {
  file.rows ??= file.hunks.flatMap((hunk, n) => [{ type: 'hunk', hunk: n, text: hunk.title }, ...hunk.lines.map((line) => ({ ...line, hunk: n }))]);
  return file.rows;
}

/** The notes left on lines, as one message to the agent. */
export function reviewNotesPrompt(notes) {
  const items = notes.map(({ path, from, to, code, text }, i) => {
    const place = from ? `:${from}${to > from ? `-${to}` : ''}` : '';
    const quoted = code ? `${code.split('\n').map((l) => `   | ${l}`).join('\n')}\n` : '';
    return `${i + 1}. @${path}${place}\n${quoted}   ${text.replace(/\n/g, '\n   ')}`;
  });
  return `I reviewed the uncommitted changes. Please make ${notes.length === 1 ? 'this change' : 'these changes'}:\n\n${items.join('\n\n')}`;
}

/** Where to cut a line so that each part fits: pairs of screen columns. */
function lineParts(row, width) {
  if (row.parts?.width === width) return row.parts;
  const parts = [];
  let start = 0;
  let col = 0;
  for (const ch of row.text) {
    const w = charDisplayWidth(ch.codePointAt(0));
    if (col + w - start > width) {
      parts.push([start, col]);
      start = col;
    }
    col += w;
  }
  parts.push([start, col]);
  parts.width = width;
  row.parts = parts;
  return parts;
}

/** How much was added against removed, in five squares. */
function shareSquares(added, removed, theme) {
  const all = added + removed;
  const green = !all ? 0 : !removed ? 5 : !added ? 0 : Math.max(1, Math.min(4, Math.round((added / all) * 5)));
  return !all ? '' : `${fg(theme.diffAddFg)}${'■'.repeat(green)}${fg(theme.diffDelFg)}${'■'.repeat(5 - green)}`;
}

function renderChanges(state, W, bodyH, theme) {
  const { view } = state;
  const files = view.files || [];
  const H = bodyH - 2;
  const file = files[view.file];
  const total = (key) => files.reduce((n, f) => n + f[key], 0);
  const stat = (f, surface) => (f.isNew && !f.removed ? `${fg(theme.accent)}new ` : '') + `${bg(surface)}${fg(theme.diffAddFg)}+${f.added} ${fg(theme.diffDelFg)}-${f.removed}`;
  const listW = W >= 96 && files.length ? 32 : 0;
  const paneW = W - listW;
  const body = [];
  let cursor = null;

  if (!file) {
    const why = view.loading ? 'Reading your changes…' : view.error || 'Nothing has changed since your last commit.';
    for (let r = 0; r < H; r += 1) {
      const text = r === Math.floor(H / 2) ? why : '';
      body.push(fillRow(`${' '.repeat(Math.max(0, Math.floor((W - visibleWidth(text)) / 2)))}${fg(theme.textMuted)}${text}`, W, theme.bg));
    }
  } else {
    const rows = changeRows(file);
    const numbers = paneW >= 60;
    const gutterW = numbers ? 11 : 6;
    const codeW = Math.max(8, paneW - gutterW - 1);
    const lang = extname(file.path).slice(1);
    const [first, last] = [Math.min(view.line, view.anchor), Math.max(view.line, view.anchor)];

    // One entry for each row on the screen. Only the ones that show are colored in.
    const drawn = [];
    rows.forEach((row, i) => {
      lineParts(row, codeW).forEach((_, part) => drawn.push({ i, part }));
      view.notes.forEach((note, n) => {
        if (note.path !== file.path || note.row !== i) return;
        wrapPlainText(cleanText(note.text), codeW - 12).forEach((text, k) => drawn.push({ i, note: n, text, head: k === 0 }));
      });
      if (view.draft !== null && i === last) {
        const typed = wrapPlainText(cleanText(view.draft), codeW - 4);
        typed.forEach((text, k) => drawn.push({ i, draft: true, text, end: k === typed.length - 1 }));
      }
    });

    const paneH = H - 1;
    view.page = paneH;
    const strip = drawn.length > paneH;
    if (view.follow !== false) {
      const start = drawn.findIndex((d) => d.i === view.line);
      const end = drawn.findLastIndex((d) => d.i === (view.draft === null ? view.line : last));
      if (end >= view.top + paneH) view.top = end - paneH + 1;
      if (start < view.top) view.top = start;
    }
    view.top = Math.max(0, Math.min(view.top, drawn.length - paneH));

    const title = lrRow(` ${fg(theme.logoBright)}${BOLD}${cleanText(file.path)}${NO_BOLD}`, `${stat(file, theme.bgPanel)} `, paneW, theme.bgPanel);
    /** One cell of the strip at the right edge: the whole file squeezed into the height of the pane. */
    const stripCell = (y) => {
      const [from, to] = [y, y + 1].map((at) => Math.floor((at * drawn.length) / paneH));
      const part = drawn.slice(from, Math.max(to, from + 1));
      const count = (type) => part.filter((d) => d.note === undefined && rows[d.i].type === type).length;
      const [adds, dels, notes] = [count('add'), count('del'), part.filter((d) => d.note !== undefined).length];
      const inView = to > view.top && from < view.top + paneH;
      const surface = inView ? theme.bgHighlight : theme.bg;
      const ink = notes ? theme.secondary : adds >= dels ? theme.diffAddFg : theme.diffDelFg;
      return hit(`vgo:${part[0].i}`, `${bg(surface)}${notes || adds || dels ? `${fg(inView ? ink : blendHex(ink, theme.bg, 0.45))}▐` : ' '}${RESET}`);
    };
    const fullW = paneW;
    const pane = [];
    for (const d of drawn.slice(view.top, view.top + paneH)) {
      const paneW = fullW - (strip ? 1 : 0);
      const row = rows[d.i];
      const selected = d.i >= first && d.i <= last;
      const edge = selected ? `${fg(theme.primary)}▌` : ' ';
      if (d.note !== undefined || d.draft) {
        const mark = `${' '.repeat(gutterW - 2)}${fg(d.draft ? theme.primary : theme.secondary)}┃ `;
        if (d.draft && d.end) cursor = { row: 3 + pane.length, col: listW + gutterW + visibleWidth(d.text) + 1 };
        const hint = d.draft && !view.draft ? `${fg(theme.textDim)}What should change here? Enter keeps the note` : `${fg(theme.text)}${d.text}`;
        pane.push(lrRow(`${mark}${hint}`, d.head ? `${button('Remove', `vnote:${d.note}`, theme, theme.bgPanel, theme.textMuted)} ` : '', paneW, theme.bgPanel));
        continue;
      }
      if (row.type === 'hunk') {
        const surface = selected ? theme.bgHighlight : theme.bgElevated;
        const canUndo = Boolean(file.hunks[row.hunk].head) && !view.staged;
        const undo = canUndo ? `${button(view.undoAsked === `all:${row.hunk}` ? 'Click again to undo' : 'Undo all of it', `vundo:${row.hunk}`, theme, surface, theme.textMuted)} ` : '';
        const name = `${edge}${fg(theme.secondary)}${`Change ${row.hunk + 1} of ${file.hunks.length}`}  ${fg(theme.textDim)}${row.text}`;
        pane.push(lrRow(hit(`vline:${d.i}`, fillRow(name, Math.max(1, paneW - visibleWidth(undo) - 1), surface)), undo, paneW, surface));
        continue;
      }
      const plain = row.type === 'add' ? theme.diffAddBg : row.type === 'del' ? theme.diffDelBg : theme.bg;
      const going = view.undoAsked && d.i >= view.undoFrom && d.i <= view.undoTo && row.type !== 'ctx';
      const surface = going ? blendHex(plain, theme.warning, 0.3) : selected ? blendHex(plain, theme.primary, 0.2) : plain;
      const ink = row.type === 'add' ? theme.diffAddFg : row.type === 'del' ? theme.diffDelFg : theme.textDim;
      let code = highlightCodeLine(row.text, lang, theme, surface);
      if (row.mark) {
        const [a, b] = row.mark.map((at) => visibleWidth(row.text.slice(0, at)));
        const strong = bg(blendHex(surface, ink, 0.34));
        code = `${sliceAnsi(code, 0, a)}${sliceAnsi(code, a, b).replaceAll(bg(surface), strong)}${sliceAnsi(code, b, Infinity)}`;
      }
      const no = (n) => String(d.part ? '' : (n ?? '')).padStart(4);
      const gutter = `${edge}${fg(theme.textDim)}${numbers ? `${no(row.oldNo)} ` : ''}${no(numbers ? row.newNo : (row.newNo ?? row.oldNo))} ${fg(ink)}${d.part ? ' ' : { add: '+', del: '-', ctx: ' ' }[row.type]}`;
      const side = row.type === 'ctx' ? surface : blendHex(surface, ink, 0.16);
      pane.push(hit(`vline:${d.i}`, fillRow(`${bg(side)}${gutter}${bg(surface)}${sliceAnsi(code, ...row.parts[d.part])}`, paneW, surface)));
    }
    if (!rows.length) pane.push(fillRow(`${' '.repeat(gutterW)}${fg(theme.textMuted)}No lines to show: only its name or mode changed, or it is not text.`, paneW, theme.bg));
    while (pane.length < paneH) pane.push(fillRow('', paneW, theme.bg));
    if (strip) pane.forEach((line, y) => (pane[y] = `${line}${stripCell(y)}`));
    pane.unshift(title);

    const listTop = Math.max(0, Math.min(view.file - Math.floor(H / 2), files.length - H));
    for (let r = 0; r < H; r += 1) {
      const f = files[listTop + r];
      let side = '';
      if (listW) {
        const on = listTop + r === view.file;
        const surface = on ? theme.bgHighlight : theme.bgElevated;
        if (f) {
          const notes = view.notes.filter((n) => n.path === f.path).length;
          const right = `${notes ? `${fg(theme.secondary)}${notes}✎ ` : ''}${stat(f, surface)} `;
          const room = Math.max(6, listW - visibleWidth(right) - 4);
          let name = cleanText(f.path);
          while (visibleWidth(name) > room) name = `…${[...name.replace(/^…/, '')].slice(1).join('')}`;
          side = hit(`vfile:${listTop + r}`, lrRow(`${on ? `${fg(theme.primary)}▌` : ' '} ${fg(on ? theme.logoBright : theme.text)}${name}`, right, listW, surface));
        } else side = fillRow('', listW, surface);
      }
      body.push(`${side}${pane[r]}`);
    }
  }

  const typing = view.draft !== null;
  const putBack = view.undone?.length ? [['u', 'put it back', 'u']] : [];
  const sendNotes = view.notes.length ? [['enter', 'send your notes', 'enter']] : [];
  const lines = screen({
    title: view.staged ? 'Staged changes' : 'Changes',
    detail: file
      ? `${fg(theme.textMuted)}${listW ? plural(files.length, 'file') : `file ${view.file + 1} of ${files.length}`}  ${fg(theme.diffAddFg)}+${total('added')} ${fg(theme.diffDelFg)}-${total('removed')}  ${shareSquares(total('added'), total('removed'), theme)}`
      : '',
    buttons: view.notes.length ? [[`Send ${plural(view.notes.length, 'note')} ↵`, 'vkey:enter', theme.primary]] : [],
    body,
    keys: typing
      ? [['enter', 'keep the note', 'enter'], ['esc', 'drop it', 'escape']]
      : !file
        ? [...putBack, ...sendNotes, ['esc', 'close', 'escape']]
        : [
            ['c', 'write a note', 'c'],
            ['↑↓', 'line'],
            ['←→', 'file'],
            ['n', 'next change', 'n'],
            ...(view.staged ? [] : [view.undoAsked ? ['x', 'press again to undo it', 'x'] : ['x', 'undo these lines', 'x']]),
            ...putBack,
            ...(view.notes.length ? sendNotes : [['drag', 'to pick more lines']]),
          ],
    W,
    theme,
  });
  return { lines, cursor };
}

/* ---------------- Race ---------------- */

const GRAPH_ROWS = 3;
const MIN_RACE_SAMPLES = 40; // about ten seconds, so that a race does not start with one wide block
const PLACE_NAMES = ['', 'First', 'Second', 'Third'];

function renderRace(state, W, bodyH, theme, drawMessage) {
  const { view } = state;
  const { lanes } = view;
  const H = bodyH - 2;
  const fits = Math.max(1, Math.min(lanes.length, Math.floor(W / 40)));
  const firstLane = Math.max(0, Math.min(view.focus - fits + 1, lanes.length - fits));
  const running = lanes.some((l) => l.msg.streaming);
  // Every graph runs from the start of the race to now, so an agent that is done stops where it finished.
  const span = Math.max(MIN_RACE_SAMPLES, ...lanes.map((l) => l.activity.length));

  const columns = lanes.slice(firstLane, firstLane + fits).map((lane, at) => {
    const index = firstLane + at;
    const width = Math.floor(W / fits) + (at < W % fits ? 1 : 0) - (at ? 1 : 0);
    const on = index === view.focus;
    const surface = on ? theme.bgHighlight : theme.bgElevated;
    const { msg } = lane;
    const status = msg.streaming
      ? `${fg(theme.warning)}running`
      : lane.place
        ? `${fg(lane.place === 1 ? theme.accent : theme.textMuted)}${PLACE_NAMES[lane.place] || `${lane.place}th`}`
        : `${fg(theme.error)}no answer`;
    const tall = H >= 20;
    const color = msg.streaming ? theme.warning : lane.place === 1 ? theme.accent : lane.place ? theme.primary : theme.error;
    const graphW = Math.max(1, tall ? width - 2 : width - 17);
    const graph = skyline(alongTime(lane.activity, span, graphW), graphW, tall ? GRAPH_ROWS : 1);
    const strip = lrRow(
      `${on ? `${fg(theme.primary)}▌` : ' '}${BOLD}${fg(on ? theme.logoBright : theme.textMuted)}${index + 1}${NO_BOLD}  ${tall ? '' : `${fg(color)}${graph[0]}`}`,
      `${status} `,
      width,
      surface,
    );
    const head = [strip, ...(tall ? graph : []).map((line, y) =>
      fillRow(`${on ? `${fg(theme.primary)}▌` : ' '}${fg(blendHex(surface, color, 1 - (0.6 * y) / (GRAPH_ROWS - 1)))}${line}`, width, surface))];

    const text = drawMessage(msg, `lane${index}`, Math.max(16, width - 1));
    const room = Math.max(1, H - 1 - head.length);
    lane.max = Math.max(0, text.length - room);
    const top = Math.min(lane.top ?? (msg.streaming ? lane.max : 0), lane.max);
    const rows = [...head.map((line) => hit(`lane:${index}`, line)), ...text.slice(top, top + room).map((line) => fillRow(` ${line}`, width, theme.bg))];
    while (rows.length < H - 1) rows.push(fillRow('', width, theme.bg));
    const more = lane.max - top;
    const use = lane.place ? ` ${button('Use this answer', `use:${index}`, theme, theme.bg, on ? theme.primary : theme.textMuted)}` : '';
    rows.push(lrRow(use, more > 0 && !msg.streaming ? `${fg(theme.textDim)}${more} more ↓ ` : '', width, theme.bg));
    return sweep(rows.slice(0, H), lane.finishedAt, color);
  });

  const body = Array.from({ length: H }, (_, r) => columns.map((rows) => rows[r]).join(`${bg(theme.bg)}${fg(theme.border)}│`));
  const lines = screen({
    title: 'Race',
    detail: `${fg(theme.text)}${cleanText(view.question).replace(/\s+/g, ' ')}`,
    buttons: running ? [['■ Stop', 'stop', theme.warning]] : [],
    body,
    keys: [
      [`1-${lanes.length}`, 'use that answer'],
      ['←→', lanes.length > fits ? plural(lanes.length - fits, 'more agent') : 'agent'],
      ['↑↓', 'scroll'],
      ['esc', running ? 'stop' : 'close', 'escape'],
      ['', 'Everyone can read your files here. Nobody can change them.'],
    ],
    W,
    theme,
  });
  return { lines, cursor: null };
}

/* ---------------- Timeline ---------------- */

/**
 * What a reply spent its time on, in milliseconds from its start: each tool step, and the model between them.
 * Null for a reply whose steps were saved without times.
 */
export function timelineSteps(msg, now = Date.now()) {
  const tools = msg?.tools || [];
  if (!msg?.startedAt || tools.some((t) => !t.startedAt)) return null;
  const at = (time) => Math.max(0, time - msg.startedAt);
  const steps = [];
  let reached = 0;
  const model = (end) => {
    if (end - reached >= 50) steps.push({ kind: 'model', start: reached, end });
  };
  for (const tool of [...tools].sort((a, b) => a.startedAt - b.startedAt)) {
    const start = at(tool.startedAt);
    const end = Math.max(start, at(tool.endedAt || (msg.streaming ? now : tool.startedAt)));
    model(start);
    steps.push({ kind: 'tool', start, end, tool });
    reached = Math.max(reached, end);
  }
  model(Math.max(reached, msg.streaming ? at(now) : msg.elapsedMs || 0));
  return steps;
}

const LOOKS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch']);
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch']);
const KINDS = [
  ['Model', (s) => s.kind === 'model', (theme) => blendHex(theme.bg, theme.textMuted, 0.7)],
  ['Looking', (s) => LOOKS.has(s.tool.name), (theme) => theme.secondary],
  ['Editing', (s) => EDITS.has(s.tool.name), (theme) => theme.accent],
  ['Running', () => true, (theme) => theme.primary],
];
const kindOf = (step) => KINDS.find(([, fits]) => fits(step));

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

function renderTimeline(state, W, bodyH, theme) {
  const { view } = state;
  const { msg } = view;
  const H = bodyH - 2;
  const steps = timelineSteps(msg);
  const body = [];
  const line = (text = '') => body.push(fillRow(text, W, theme.bg));
  const total = Math.max(1, ...(steps || []).map((s) => s.end));
  const long = (s) => s.end - s.start;

  if (!steps) {
    line();
    line(`  ${fg(theme.textMuted)}This reply was saved before SkimpCode kept the time of each step.`);
  } else {
    const nameW = Math.max(12, Math.min(52, Math.floor(W * 0.36)));
    const barW = Math.max(4, W - nameW - 12);
    const tools = steps.filter((s) => s.kind === 'tool');
    const slowest = tools.reduce((a, b) => (!a || long(b) > long(a) ? b : a), null);
    const modelTime = steps.filter((s) => s.kind === 'model').reduce((n, s) => n + long(s), 0);
    const name = (s) => {
      const verb = s.kind === 'model' ? 'Model' : TOOL_VERBS[s.tool.name] || cleanText(s.tool.name || 'Step');
      return [verb, s.kind === 'model' ? 'thinking and writing' : maskSecrets(cleanText(s.tool.target || '')).replace(/\s+/g, ' ')];
    };
    line();
    const share = Math.round((modelTime / total) * 100);
    const muted = fg(theme.textMuted);
    const facts = [
      `${muted}The model took ${fg(theme.text)}${fmtElapsed(modelTime)}${muted} (${share}%).`,
      ...(slowest ? [`${muted}Slowest step: ${fg(theme.logoBright)}${name(slowest).join(' ')}${muted}, ${fmtElapsed(long(slowest))}.`] : []),
    ];
    const summary = facts.join(' ');
    line(`  ${truncateAnsi(visibleWidth(summary) <= W - 3 ? summary : facts.at(-1), W - 3)}`);
    line();
    const spent = KINDS.map(([label, , paint]) => ({ label, color: paint(theme), ms: steps.filter((s) => kindOf(s)[0] === label).reduce((n, s) => n + long(s), 0) })).filter((k) => k.ms > 0);
    if (H >= 14 && spent.length) {
      const all = spent.reduce((n, k) => n + k.ms, 0);
      let at = 0;
      let drawn = 0;
      const pieces = spent.map((k) => {
        at += k.ms;
        const width = Math.round((at / all) * (W - 4)) - drawn;
        drawn += width;
        return `${fg(k.color)}${'▀'.repeat(Math.max(0, width))}`;
      });
      line(`  ${pieces.join('')}`);
      line(`  ${spent.map((k) => `${fg(k.color)}■ ${fg(theme.textMuted)}${k.label} ${fg(theme.text)}${fmtElapsed(k.ms)}`).join('   ')}`);
      line();
    }
    const half = fmtElapsed(total / 2);
    line(`${' '.repeat(nameW + 1)}${fg(theme.textDim)}0s${half.padStart(Math.max(0, Math.floor(barW / 2) - 2 + half.length))}${fmtElapsed(total).padStart(Math.max(0, barW - Math.floor(barW / 2) - half.length))}`);
    // On opening, time runs once from the start to the end.
    const age = view.openedAt ? Date.now() - view.openedAt : Infinity;
    const played = age >= TIMELINE_MS ? 1 : 1 - (1 - age / TIMELINE_MS) ** 2;
    const reached = played === 1 ? barW : Math.floor(played * barW);

    const room = Math.max(1, H - body.length);
    view.max = Math.max(0, steps.length - room);
    view.top = Math.max(0, Math.min(view.top || 0, view.max));
    for (const s of steps.slice(view.top, view.top + room)) {
      const [verb, target] = name(s);
      const isTool = s.kind === 'tool';
      const color = s.tool?.ok === false ? theme.error : s.tool?.done === false ? theme.warning : kindOf(s)[2](theme);
      const from = Math.min(barW - 1, Math.floor((s.start / total) * barW));
      const eighths = Math.max(1, Math.round((long(s) / total) * barW * 8));
      const bar = isTool ? `${'█'.repeat(Math.floor(eighths / 8))}${EIGHTHS[eighths % 8]}` : '╌'.repeat(Math.max(1, Math.round(eighths / 8)));
      const label = truncateAnsi(`  ${isTool ? `${fg(theme.logoBright)}${BOLD}${verb}${NO_BOLD}` : `${fg(theme.textDim)}${verb}`} ${fg(isTool ? theme.textMuted : theme.textDim)}${target}`, nameW);
      const track = `${' '.repeat(from)}${fg(color)}${bar}`;
      const cut = truncateAnsi(track, reached, '');
      const head = played < 1 ? `${' '.repeat(Math.max(0, reached - visibleWidth(cut)))}${fg(theme.logoBright)}▏` : '';
      line(`${fillRow(label, nameW + 1, theme.bg)}${bg(theme.bg)}${fillRow(`${cut}${head}`, barW + 1, theme.bg)}${bg(theme.bg)}${fg(s === slowest ? theme.logoBright : theme.textMuted)}${fmtElapsed(long(s))}`);
    }
  }
  while (body.length < H) line();

  const tokens = (msg.inputTokens || 0) + (msg.tokensOut || 0);
  const count = (steps || []).filter((s) => s.kind === 'tool').length;
  const lines = screen({
    title: 'Timeline',
    detail: `${fg(theme.textMuted)}${[PROVIDER_NAMES[msg.provider], steps && fmtElapsed(total), steps && plural(count, 'step'), tokens && `${fmtTokens(tokens)} tokens`].filter(Boolean).join(' · ')}`,
    buttons: [],
    body: body.slice(0, H),
    keys: [['↑↓', 'scroll'], ['esc', 'close', 'escape'], ['', `${ITALIC}Dashes are the model. Bars are steps it ran.${NO_ITALIC}`]],
    W,
    theme,
  });
  return { lines, cursor: null };
}

/** Draws `state.view` over `bodyH` rows. `drawMessage(msg, id, width)` is the chat's own way of drawing a reply. */
export function renderView(state, W, bodyH, theme, drawMessage) {
  const draw = { changes: renderChanges, race: renderRace, timeline: renderTimeline }[state.view.kind];
  const { lines, cursor } = draw(state, W, bodyH, theme, drawMessage);
  return { lines: lines.slice(0, bodyH), cursor, maxScroll: 0 };
}
