/**
 * Layout and drawing for the SkimpCode terminal app.
 *
 * `renderScreen` returns the rows to print and the click zones found in them. Anything clickable is drawn with
 * `hit(action, text)`; app.mjs runs the action. Finished messages are drawn once and cached.
 */
import os from 'node:os';
import {
  AGENT_MODES,
  bg,
  blendHex,
  BOLD,
  button,
  charDisplayWidth,
  cleanText,
  dropHits,
  fg,
  fillRow,
  fmtElapsed,
  fmtTokens,
  getTheme,
  hit,
  ITALIC,
  LOGO_COMPACT,
  LOGO_FULL,
  lrRow,
  maskSecrets,
  NO_BOLD,
  NO_ITALIC,
  plural,
  PROVIDER_NAMES,
  RESET,
  SAFETY,
  takeHits,
  THEME_LIST,
  truncateAnsi,
  visibleWidth,
  wrapPlainText,
} from './themes.mjs';
import { SETUP_CHOICES } from './engine.mjs';
import { renderMarkdownLines } from './markdown.mjs';
import { CHAT_PLACES, drawTerrain, PANEL_PLACES, projectHills } from './terrain.mjs';
import { activityRidge, canMove, glowTail, renderView, reveal, shimmer, sweep, TOOL_VERBS } from './views.mjs';

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** Every command, in menu order. `alias` is the older name, which still works. */
export const SLASH_COMMANDS = Object.freeze([
  { group: 'Chat', cmd: '/new', key: 'ctrl+x n', desc: 'Start a new chat' },
  { group: 'Chat', cmd: '/chats', alias: '/sessions', key: 'ctrl+x l', desc: 'Open an earlier chat' },
  { group: 'Chat', cmd: '/copy', key: 'ctrl+x y', desc: 'Copy the last reply' },
  { group: 'Chat', cmd: '/undo', key: 'ctrl+x u', desc: 'Take back the last message and its changes to files' },
  { group: 'Chat', cmd: '/redo', key: 'ctrl+x r', desc: 'Repeat what undo took back' },
  { group: 'Chat', cmd: '/compact', key: 'ctrl+x c', desc: 'Forget older messages to save tokens' },
  { group: 'Chat', cmd: '/export', key: 'ctrl+x x', desc: 'Save this chat as a file' },
  { group: 'Code', cmd: '/diff', key: 'ctrl+x d', desc: 'Go through what changed, leave notes, undo parts' },
  { group: 'Code', cmd: '/race', key: '', desc: 'Ask several agents at once, then pick an answer' },
  { group: 'Code', cmd: '/timeline', key: 'ctrl+x i', desc: 'See where the time went in the last reply' },
  { group: 'Code', cmd: '/review', key: 'ctrl+x v', desc: 'Check changes for keys and unsafe code' },
  { group: 'Code', cmd: '/editor', key: 'ctrl+x e', desc: 'Write your message in your own editor' },
  { group: 'Settings', cmd: '/mode', key: 'tab', desc: 'Choose Build, Plan, Review or Quick' },
  { group: 'Settings', cmd: '/model', alias: '/models', key: 'ctrl+x m', desc: 'Choose a model' },
  { group: 'Settings', cmd: '/safety', alias: '/sandbox', key: 'ctrl+x s', desc: 'Choose what may be changed' },
  { group: 'Settings', cmd: '/theme', alias: '/themes', key: 'ctrl+t', desc: 'Change the colors' },
  { group: 'Settings', cmd: '/sidebar', key: 'ctrl+x b', desc: 'Show or hide the side panel' },
  { group: 'Settings', cmd: '/motion', key: '', desc: 'Turn the moving map and other motion off or on' },
  { group: 'Settings', cmd: '/secrets', key: '', desc: 'Show API keys and passwords, or hide them again' },
  { group: 'Settings', cmd: '/mouse', key: '', desc: 'Turn clicking off to select text, or back on' },
  { group: 'More', cmd: '/thinking', key: 'ctrl+o', desc: "Show or hide the model's thinking" },
  { group: 'More', cmd: '/details', key: '', desc: 'Show or hide speed and other details' },
  { group: 'More', cmd: '/rules', key: '', desc: 'List the rules for this project' },
  { group: 'More', cmd: '/hooks', key: '', desc: 'List the hooks that run here' },
  { group: 'More', cmd: '/doctor', key: '', desc: 'Check your setup' },
  { group: 'More', cmd: '/help', key: 'ctrl+p', desc: 'Show all commands' },
  { group: 'More', cmd: '/quit', key: 'ctrl+x q', desc: 'Close SkimpCode' },
]);

/** What each letter does after ctrl+x. */
export const CTRL_X_KEYS = Object.freeze({
  ...Object.fromEntries(SLASH_COMMANDS.filter((c) => c.key.startsWith('ctrl+x ')).map((c) => [c.key.at(-1), c.cmd])),
  t: '/theme',
  h: '/help',
});

/* ---------------- Message Cache ---------------- */

const _msgRenderCache = new WeakMap();
let _cacheHits = 0;
let _cacheMisses = 0;

export function getRenderCacheStats() {
  return { hits: _cacheHits, misses: _cacheMisses };
}

export function resetRenderCacheStats() {
  _cacheHits = 0;
  _cacheMisses = 0;
}

/* ---------------- Small Helpers ---------------- */

function shortenPath(p) {
  const home = os.homedir();
  return cleanText(String(p || '').startsWith(home) ? `~${String(p).slice(home.length)}` : p);
}

function getAgentMode(id) {
  return AGENT_MODES.find((m) => m.id === id) || AGENT_MODES[0];
}

export function chatTitle(session) {
  const title = cleanText(session?.title || '').replace(/\n/g, ' ');
  return !title || title === 'New session' ? 'New chat' : title;
}

/** Saved chats that belong to this folder, newest first. The open one is always included. */
export function folderChats(state) {
  return (state.sessions || []).filter((s) => s.id === state.session.id || (s.cwd === state.cwd && s.messages?.length));
}

function modelLabel(provider, model) {
  const name = PROVIDER_NAMES[provider] || 'SkimpCode';
  return provider === 'auto' || !model ? name : `${name} · ${cleanText(model)}`;
}

/** What the next message may really change. Plan and Review never write, whatever the setting says. */
function safetyTag(state, theme) {
  const shell = state.input.startsWith('!');
  const id = !shell && getAgentMode(state.agentMode).defaultSandbox === 'read-only' ? 'read-only' : state.sandboxMode;
  const unprotected = id !== 'off' && state.workspace?.sandbox?.available === false;
  return {
    label: unprotected ? 'No sandbox found' : SAFETY[id]?.label || id,
    color: unprotected || id === 'off' ? theme.warning : theme.textMuted,
  };
}

function centered(text, width, surfaceBg) {
  return fillRow(`${' '.repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2)))}${text}`, width, surfaceBg);
}

/** Which rows of a list are showing. Moves only as far as needed, so a list never jumps under the mouse. */
function listTop(box, count, size) {
  const index = Math.max(0, Math.min(box.index || 0, count - 1));
  let top = Math.max(0, Math.min(box.top || 0, count - size));
  if (index < top) top = index;
  else if (index >= top + size) top = index - size + 1;
  box.top = top;
  box.size = size;
  return top;
}

/* ---------------- Composer ---------------- */

/** Typed control characters (a pasted tab, for example) show as one space. */
const inputCharWidth = (ch) => (ch < ' ' || (ch >= '\x7f' && ch < '\xa0') ? 1 : charDisplayWidth(ch.codePointAt(0)));

/** The place in `text` between `start` and `end` that is `dx` screen columns in. */
export function offsetAtColumn(text, start, end, dx) {
  let pos = start;
  let width = 0;
  for (const ch of text.slice(start, end)) {
    width += inputCharWidth(ch);
    if (width > dx) break;
    pos += ch.length;
  }
  return pos;
}

function layoutInputLines(text, cursorPos, innerWidth, maxRows) {
  const w = Math.max(8, innerWidth);
  const cursor = Math.max(0, Math.min(text.length, cursorPos));
  const rows = [];
  let row = { text: '', start: 0, end: 0, width: 0 };
  let pos = 0;
  for (const ch of text) {
    const cw = inputCharWidth(ch);
    if (ch === '\n' || row.width + cw > w) {
      rows.push({ ...row, end: pos });
      row = { text: '', start: ch === '\n' ? pos + 1 : pos, width: 0 };
    }
    if (ch !== '\n') {
      row.text += ch < ' ' || (ch >= '\x7f' && ch < '\xa0') ? ' ' : ch;
      row.width += cw;
    }
    pos += ch.length;
  }
  rows.push({ ...row, end: pos });

  const curRow = rows.findLastIndex((r) => r.start <= cursor);
  const cursorCol = [...text.slice(rows[curRow].start, cursor)].reduce((n, ch) => n + inputCharWidth(ch), 0);
  const first = Math.max(0, Math.min(curRow - maxRows + 1, rows.length - maxRows));
  return { rows: rows.slice(first, first + maxRows), cursorRowOffset: curRow - first, cursorCol: Math.min(w - 1, cursorCol) };
}

function renderComposerBox(state, boxWidth, theme, { isHome = false } = {}) {
  const mode = getAgentMode(state.agentMode);
  const isShell = state.input.startsWith('!');
  const search = state.historySearch;
  const accent = search ? theme.secondary : isShell ? theme.warning : theme[mode.colorKey] || theme.primary;
  const boxBg = theme.bgInput;
  const innerW = Math.max(12, boxWidth - 4);
  const bar = `${fg(accent)}┃${bg(boxBg)} `;
  const row = (text = '') => fillRow(`${bar}${text}`, boxWidth, boxBg);
  const rows = [];

  if (search) {
    const match = search.match ? truncateAnsi(cleanText(search.match).replace(/\n/g, ' '), Math.max(8, innerW - 24)) : 'nothing found';
    rows.push(row(`${fg(theme.secondary)}${BOLD}Find an earlier message${NO_BOLD} ${fg(theme.text)}${cleanText(search.query)}▏ ${fg(theme.textMuted)}${match}`));
  } else if (state.busy && !isHome) rows.push(row(`${fg(theme.primary)}${activityRidge(state.activity || [], innerW)}`));
  else rows.push(row());

  const layout = layoutInputLines(state.input, state.cursorPos, innerW, isHome ? 3 : 4);
  layout.rows.forEach((line, i) => {
    const styled = !state.input
      ? `${fg(theme.textDim)}${truncateAnsi(isHome ? 'What do you want to build or fix?' : state.busy ? 'Type your next message. It sends when this one is done' : 'Ask for a change, or ask a question', innerW)}`
      : i === 0 && isShell && line.start === 0
        ? `${fg(theme.warning)}${BOLD}!${NO_BOLD}${fg(theme.text)}${line.text.slice(1)}`
        : `${line.start === 0 && state.input.startsWith('/') ? fg(theme.primary) : fg(theme.text)}${line.text}`;
    rows.push(row(hit(`cursor:${line.start}:${line.end}`, fillRow(styled, innerW, boxBg))));
  });
  if (isHome && !state.input) rows.push(row());

  const modeName = isShell ? 'Terminal command' : `${mode.label} ▾`;
  const modeButton = hit('cmd:/mode', `${bg(blendHex(accent, boxBg, 0.78))}${fg(accent)}${BOLD} ${modeName} ${NO_BOLD}`);
  const safety = safetyTag(state, theme);
  const left = [
    modeButton,
    hit('cmd:/model', `${fg(theme.text)} ${modelLabel(state.provider, state.model)} ▾ `),
    hit('cmd:/safety', `${fg(safety.color)} ${safety.label} ▾ `),
  ].join(`${bg(boxBg)} `);
  const right = state.busy
    ? `${fg(theme.primary)}${SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length]} ${fmtElapsed(Date.now() - (state.busySince || Date.now()))}  ${button('■ Stop', 'stop', theme, boxBg, theme.warning)} `
    : `${button('Send ↵', 'send', theme, boxBg, state.input.trim() ? accent : theme.textDim)} `;
  rows.push(lrRow(`${bar}${left}`, right, boxWidth, boxBg));

  return {
    rows,
    cursorLineIdx: 1 + layout.cursorRowOffset,
    cursorColOffset: 2 + layout.cursorCol,
  };
}

/** The list that opens while typing `/command` or `@file`. Uses at most `maxRows` rows. */
function renderAutocompletePopover(state, width, theme, maxRows) {
  const ac = state.autocomplete;
  if (!ac?.items?.length || maxRows < 3) return [];
  const boxBg = theme.bgPanel;
  const title = ac.kind === 'file' ? ' Add a file ' : ' Commands ';
  const lines = [
    fillRow(`${fg(theme.border)}╭${fg(theme.primary)}${BOLD}${title}${NO_BOLD}${fg(theme.border)}${'─'.repeat(Math.max(1, width - visibleWidth(title) - 2))}╮`, width, theme.bg),
  ];
  const size = Math.min(8, maxRows - 2, ac.items.length);
  const top = listTop(ac, ac.items.length, size);
  const side = `${bg(theme.bg)}${fg(theme.border)}│`;

  for (let i = top; i < top + size; i += 1) {
    const item = ac.items[i];
    const selected = i === ac.index;
    const mark = selected ? `${fg(theme.primary)}▸ ` : '  ';
    const left =
      ac.kind === 'file'
        ? `${mark}${selected ? BOLD + fg(theme.logoBright) : fg(theme.text)}${cleanText(item)}${NO_BOLD}`
        : `${mark}${fg(theme.primary)}${BOLD}${item.cmd.padEnd(10)}${NO_BOLD} ${fg(selected ? theme.text : theme.textMuted)}${item.desc}`;
    const right = item.key ? `${fg(theme.textDim)}${item.key} ` : '';
    lines.push(`${side}${hit(`pick:${i}`, lrRow(left, right, Math.max(4, width - 2), selected ? theme.bgHighlight : boxBg))}${side}${RESET}`);
  }
  lines.push(fillRow(`${fg(theme.border)}╰${'─'.repeat(Math.max(1, width - 2))}╯`, width, theme.bg));
  return lines;
}

/* ---------------- Messages ---------------- */

/** Whether a message's `part` (`thinking` or `tools`) is open: the global setting, flipped by a click on that message. */
function isOpen(state, msg, part) {
  const global = part === 'thinking' ? state.showThinking : state.showDetails;
  return Boolean(global) !== Boolean(state.flipped?.[part]?.has(msg));
}

const MAX_TOOL_ROWS = 5;

/** Draws one message. Finished messages are cached until something that changes their look does. */
function renderSingleMessage(msg, idx, isLast, width, theme, state) {
  const thinkingOpen = isOpen(state, msg, 'thinking');
  const toolsOpen = isOpen(state, msg, 'tools');
  const canCache = !msg.streaming;
  const mask = state.showSecrets ? cleanText : (text) => maskSecrets(cleanText(text));
  const cacheKey = canCache
    ? [idx, isLast, width, theme.id, state.showSecrets, state.showDetails, thinkingOpen, toolsOpen, msg.content?.length, msg.tools?.length, msg.thinking?.length].join('|')
    : null;

  if (canCache) {
    const prev = _msgRenderCache.get(msg);
    if (prev && prev.key === cacheKey) {
      _cacheHits += 1;
      return prev.lines;
    }
    _cacheMisses += 1;
  }

  const out = [];
  const innerW = Math.max(16, width - 4);
  const spin = SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length];
  const content = mask(msg.label || msg.content || '');
  const copy = (surface) => `  ${button('Copy', `copy:${idx}`, theme, surface, theme.textMuted)} `;
  const codeButton = (n) => hit(`code:${idx}:${n}`, `${bg(theme.bgHighlight)}${fg(theme.textMuted)} Copy `);
  const buttonRow = (buttons, surface) => buttons.map(([label, action]) => button(label, action, theme, surface, theme.primary)).join('  ');

  if (msg.role === 'user') {
    const cardBg = theme.bgElevated;
    const mode = getAgentMode(msg.agentMode || state.agentMode);
    const bar = `${fg(theme[mode.colorKey] || theme.primary)}┃ `;
    const left = `${bar}${fg(theme.logoBright)}${BOLD}You${NO_BOLD}${mode.id === 'build' ? '' : ` ${fg(theme.textDim)}· ${mode.label}`}`;
    out.push(lrRow(left, msg.time ? `${fg(theme.textDim)}${msg.time} ` : '', width, cardBg));
    for (const line of wrapPlainText(content, innerW)) out.push(fillRow(`${bar}${fg(theme.text)}${line}`, width, cardBg));
    if (msg.files?.length) {
      const chips = msg.files.map((f) => `${bg(theme.bgHighlight)}${fg(theme.accent)} @${cleanText(f)} ${bg(cardBg)}`).join(' ');
      out.push(fillRow(`${bar}${chips}`, width, cardBg));
    }
  } else if (msg.role === 'shell') {
    const cardBg = theme.codeBg;
    const bar = `${fg(msg.ok === false ? theme.error : msg.streaming ? theme.warning : theme.accent)}┃ `;
    const status = msg.streaming
      ? `${fg(theme.warning)}${spin} running `
      : `${msg.ok ? `${fg(theme.accent)}✓ done` : `${fg(theme.error)}✗ failed (exit ${msg.code ?? 1})`}${copy(cardBg)}`;
    out.push(lrRow(`${bar}${fg(theme.warning)}${BOLD}$ ${NO_BOLD}${fg(theme.logoBright)}${mask(msg.command || '').replace(/\n/g, ' ')}`, status, width, cardBg));
    const all = content.split('\n');
    const shown = all.slice(0, toolsOpen ? 400 : 18);
    for (const line of shown) {
      for (const chunk of wrapPlainText(line, innerW)) out.push(fillRow(`${bar}${fg(theme.textMuted)}${chunk}`, width, cardBg));
    }
    if (all.length > 18) {
      const label = toolsOpen ? (all.length > 400 ? 'Show less (Copy has the rest)' : 'Show less') : `Show ${all.length - 18} more lines`;
      out.push(fillRow(`${bar}${hit(`tools:${idx}`, `${fg(theme.primary)}${label}`)}`, width, cardBg));
    }
  } else if (msg.role === 'system') {
    const cardBg = theme.bgPanel;
    const bar = `${fg(msg.tone === 'error' ? theme.error : msg.tone === 'accent' ? theme.accent : theme.secondary)}┃ `;
    for (const line of renderMarkdownLines(content, innerW, theme, cardBg, codeButton)) out.push(fillRow(`${bar}${line}`, width, cardBg));
    if (msg.buttons?.length && isLast) out.push(fillRow(bar, width, cardBg), fillRow(`${bar}${buttonRow(msg.buttons, cardBg)}`, width, cardBg));
  } else {
    const bar = `${fg(msg.error ? theme.error : theme.primary)}┃ `;
    const row = (text) => fillRow(`${bar}${text}`, width, theme.bg);
    const seconds = fmtElapsed(msg.streaming ? Math.max(1, Date.now() - (msg.startedAt || Date.now())) : msg.elapsedMs);
    const facts = [
      seconds,
      msg.tokensOut ? `${fmtTokens((msg.inputTokens || 0) + msg.tokensOut)} tokens` : '',
      state.showDetails && msg.tokPerSec > 0 ? `${msg.tokPerSec} tok/s` : '',
      state.showDetails && msg.cachedTokens > 0 && msg.inputTokens > 0 ? `${Math.round((msg.cachedTokens / msg.inputTokens) * 100)}% cached` : '',
    ].filter(Boolean).join(' · ');
    const right = msg.streaming ? `${fg(theme.primary)}${spin} ${seconds} ` : `${hit(`timeline:${idx}`, `${fg(theme.textDim)}${facts}`)}${content ? copy(theme.bg) : ' '}`;
    out.push(lrRow(`${bar}${BOLD}◆ ${modelLabel(msg.provider || state.provider, msg.model === 'smart' ? '' : msg.model)}${NO_BOLD}`, right, width, theme.bg));

    if (msg.thinking) {
      const thinking = mask(msg.thinking);
      if (thinkingOpen) {
        out.push(row(hit(`think:${idx}`, `${fg(theme.secondary)}▾ ${ITALIC}Thinking${NO_ITALIC}`)));
        for (const line of wrapPlainText(thinking.slice(0, 4000), innerW - 2)) out.push(row(`  ${fg(theme.textDim)}${ITALIC}${line}${NO_ITALIC}`));
      } else {
        const first = thinking.replace(/\s+/g, ' ').trim();
        out.push(row(hit(`think:${idx}`, `${fg(theme.secondary)}▸ ${fg(theme.textDim)}${ITALIC}Thinking: ${truncateAnsi(first, Math.max(8, innerW - 14))}${NO_ITALIC}`)));
      }
    }

    const tools = msg.tools || [];
    const shown = toolsOpen ? tools : tools.slice(-MAX_TOOL_ROWS);
    if (tools.length > MAX_TOOL_ROWS) {
      out.push(row(hit(`tools:${idx}`, `${fg(theme.textDim)}${toolsOpen ? '▾ Show fewer steps' : `▸ ${plural(tools.length - MAX_TOOL_ROWS, 'earlier step')}`}`)));
    }
    for (const tool of shown) {
      const icon = !tool.done ? `${fg(theme.warning)}${spin}` : tool.ok !== false ? `${fg(theme.accent)}✓` : `${fg(theme.error)}✗`;
      const verb = TOOL_VERBS[tool.name] || cleanText(tool.name || 'Step');
      const target = mask(tool.target || '').replace(/\n/g, ' ');
      const room = Math.max(10, innerW - visibleWidth(verb) - 5);
      const [first = '', ...rest] = toolsOpen ? wrapPlainText(target, room) : [truncateAnsi(target, room)];
      out.push(row(hit(`tools:${idx}`, `  ${icon} ${fg(theme.logoBright)}${BOLD}${verb}${NO_BOLD} ${fg(theme.textMuted)}${first}`)));
      for (const line of rest) out.push(row(`${' '.repeat(visibleWidth(verb) + 5)}${fg(theme.textMuted)}${line}`));
    }

    if (content) {
      const lines = renderMarkdownLines(content, innerW, theme, theme.bg, codeButton);
      const writing = msg.streaming && canMove(state) && tools.every((t) => t.done);
      for (const line of writing ? glowTail(lines, theme) : lines) out.push(row(line));
    } else if (msg.streaming) {
      const active = tools.find((t) => !t.done);
      const text = active ? 'Working on it…' : 'Thinking…';
      out.push(row(`${ITALIC}${canMove(state) ? shimmer(text, theme) : `${fg(theme.textDim)}${text}`}${NO_ITALIC}`));
    }

    if (state.showDetails) {
      const details = [
        msg.routeReason ? 'model picked by Auto' : '',
        msg.resumedNative ? 'continued the same conversation' : '',
        msg.sandboxBackend && msg.sandboxBackend !== 'none' ? `sandbox: ${msg.sandboxBackend}` : '',
        msg.matchedRules?.length ? `rules: ${cleanText(msg.matchedRules.join(', '))}` : '',
        msg.hookContextCount > 0 ? `${plural(msg.hookContextCount, 'hook')} added context` : '',
      ].filter(Boolean).join(' · ');
      for (const line of details ? wrapPlainText(details, innerW) : []) out.push(row(`${fg(theme.textDim)}${line}`));
    }
    if (msg.error && isLast) out.push(row(''), row(buttonRow([['Try again', 'retry'], ['Choose another model', 'cmd:/model']], theme.bg)));
  }

  if (canCache) _msgRenderCache.set(msg, { key: cacheKey, lines: out });
  return out;
}

function renderMessageStream(messages, width, theme, state) {
  const out = [];
  for (let idx = 0; idx < messages.length; idx += 1) {
    if (idx > 0) out.push(fillRow('', width, theme.bg));
    const msg = messages[idx];
    let lines = renderSingleMessage(msg, idx, idx === messages.length - 1, width, theme, state);
    if (state.finished?.msg === msg) lines = sweep(lines, state.finished.at, msg.error || msg.ok === false ? theme.error : theme.primary);
    for (let j = 0; j < lines.length; j += 1) out.push(lines[j]);
  }
  return out;
}

/* ---------------- Side Panel ---------------- */

const MIN_MAP_ROWS = 7;

/** The start screen's map again, small enough to sit by a chat. The folder being worked in glows. */
function chatMap(state, theme, { max, ...options }) {
  const { heat = {}, working } = state;
  const hills = projectHills(state.fileIndex, state.workspace?.modifiedFiles, { max, keep: Object.keys(heat) });
  return hills.length ? drawTerrain({ hills, clock: state.clock, heat, working, theme, ...options }) : null;
}

/** Changed files, recent chats and, with `showMap`, the map in what is left. Every row is clickable. */
function renderSidebar(state, sideW, bodyH, theme, showMap) {
  const sBg = theme.bgElevated;
  const innerW = Math.max(12, sideW - 3);
  const rows = [];
  const push = (str = '') => rows.push(fillRow(`${fg(theme.border)}│ ${str}`, sideW, sBg));
  const heading = (title, label, action) =>
    push(lrRow(`${fg(theme.textDim)}${BOLD}${title}${NO_BOLD}`, label ? hit(action, `${fg(theme.primary)}${label}`) : '', innerW, sBg));

  const files = state.workspace?.modifiedFiles || [];
  const chats = folderChats(state);
  const chatRows = Math.min(5, chats.length);

  push();
  heading(files.length ? `CHANGED FILES (${files.length})` : 'CHANGED FILES', files.length ? 'See all' : '', 'cmd:/diff');
  if (!files.length) push(`${fg(theme.textDim)}${state.hydrated === false ? 'Looking…' : 'None yet'}`);
  const room = Math.max(1, bodyH - rows.length - chatRows - 6);
  for (const f of files.slice(0, room)) {
    const path = cleanText(f.path);
    const stat = f.untracked ? `${fg(theme.accent)}new` : `${fg(theme.diffAddFg)}+${f.added} ${fg(theme.diffDelFg)}-${f.removed}`;
    const budget = Math.max(6, innerW - visibleWidth(stat) - 1);
    let name = path;
    while (visibleWidth(name) > budget) name = `…${[...name.replace(/^…/, '')].slice(1).join('')}`;
    push(hit(`file:${encodeURIComponent(f.path)}`, lrRow(`${fg(theme.text)}${name}`, stat, innerW, sBg)));
  }
  if (files.length > room) push(hit('cmd:/diff', `${fg(theme.textDim)}and ${files.length - room} more`));

  push();
  heading('RECENT CHATS', '+ New', 'cmd:/new');
  for (const s of chats.slice(0, chatRows)) {
    const active = s.id === state.session.id;
    const mark = active ? `${fg(theme.primary)}▸ ${fg(theme.logoBright)}${BOLD}` : `  ${fg(theme.textMuted)}`;
    push(hit(`session:${s.id}`, fillRow(`${mark}${truncateAnsi(chatTitle(s), innerW - 2)}${NO_BOLD}`, innerW, sBg)));
  }

  const used = state.session.tokensUsed || 0;
  const blank = bodyH - rows.length - (used > 0 ? 1 : 0);
  const map = showMap && blank >= MIN_MAP_ROWS
    ? chatMap(state, { ...theme, bg: sBg }, { cols: sideW - 1, rows: blank, max: 3, places: PANEL_PLACES, horizon: 0, scale: 0.55 })
    : null;
  for (let r = 0; map && r < blank; r += 1) rows.push(fillRow(`${fg(theme.border)}│${map.span(r, 0, sideW - 1)}`, sideW, sBg));
  while (rows.length < bodyH) push();
  if (used > 0) {
    const reused = Math.min(99, Math.round(((state.session.cachedTokens || 0) / used) * 100));
    rows[bodyH - 1] = fillRow(`${fg(theme.border)}│ ${fg(theme.textDim)}${fmtTokens(used)} tokens used${reused > 0 ? `, ${reused}% cached` : ''}`, sideW, sBg);
  }
  return rows.slice(0, bodyH);
}

/* ---------------- Menus ---------------- */

function modalContent(state, theme, innerW) {
  const modal = state.modal;
  const title = (text, on) => `${on ? fg(theme.primary) : fg(theme.logoBright)}${BOLD}${text}${NO_BOLD}`;
  const dot = (on) => (on ? `${fg(theme.accent)}● ` : '  ');

  if (modal.kind === 'palette') {
    const wide = innerW >= 64;
    const commands = modal.items || state.commands || SLASH_COMMANDS;
    return {
      title: 'Commands',
      subtitle: modal.query ? `Search: ${cleanText(modal.query)}▏` : 'Type to search',
      items: commands.map((c, i) => ({
        left: `${wide ? `${fg(theme.textDim)}${(c.group === commands[i - 1]?.group ? '' : c.group).padEnd(10)}` : ''}${fg(theme.primary)}${BOLD}${c.cmd.padEnd(10)}${NO_BOLD} ${fg(theme.text)}${c.desc}`,
        right: `${fg(theme.textDim)}${c.key}`,
      })),
    };
  }
  if (modal.kind === 'themes') {
    return {
      title: 'Colors',
      subtitle: `${theme.name}: ${theme.tagline}`,
      items: THEME_LIST.map((t) => ({
        left: `${dot(t.id === state.themeId)}${title(t.name)}`,
        right: `${fg(t.bg)}█${fg(t.primary)}█${fg(t.secondary)}█${fg(t.accent)}█${fg(t.warning)}█`,
      })),
    };
  }
  if (modal.kind === 'models') {
    return {
      title: 'Choose a model',
      subtitle: 'Auto is a good start: quick models for questions, strong ones for edits',
      items: modal.items.map((m) => {
        const ready = Boolean(state.availability?.[m.provider]);
        const current = m.provider === state.provider && (m.model === state.model || m.provider === 'auto');
        return {
          left: `${dot(current)}${ready ? title(cleanText(m.label), current) : `${fg(theme.textDim)}${cleanText(m.label)}`}`,
          right: `${fg(theme.textDim)}${ready ? m.tier : 'not set up'}`,
        };
      }),
    };
  }
  if (modal.kind === 'sessions') {
    return {
      title: 'Chats in this folder',
      subtitle: 'Pick one to carry on, or press n for a new chat',
      items: modal.items.map((s) => ({
        left: `${dot(s.id === state.session.id)}${title(chatTitle(s), s.id === state.session.id)}`,
        right: `${fg(theme.textDim)}${plural(s.messages?.length || 0, 'message')}`,
      })),
    };
  }
  if (modal.kind === 'ask') {
    modal.items = wrapPlainText(modal.detail, innerW); // all of it, however long: ↑↓ shows the rest
    const button = (answer, key, label) => hit(`answer:${answer}`, `${fg(theme.primary)}${BOLD}${key}${NO_BOLD} ${fg(theme.text)}${label}`);
    return {
      title: modal.title,
      subtitle: modal.reason,
      items: modal.items.map((line) => ({ left: `${fg(theme.logoBright)}${line}`, right: '' })),
      footer: `${button('allow', 'y', 'yes')}${fg(theme.textDim)} · ${button('deny', 'n', 'no')}`,
      close: 'esc is no',
    };
  }
  if (modal.kind === 'mode') {
    return {
      title: 'How should it work?',
      subtitle: 'Tab switches between these at any time',
      items: modal.items.map((m) => ({
        left: `${dot(m.id === state.agentMode)}${title(m.label.padEnd(8), m.id === state.agentMode)} ${fg(theme.textMuted)}${m.shortDesc}`,
        right: '',
      })),
    };
  }
  const sandbox = state.workspace?.sandbox;
  const readOnlyMode = getAgentMode(state.agentMode).defaultSandbox === 'read-only';
  return {
    title: 'What may it change?',
    subtitle: sandbox?.available
      ? readOnlyMode
        ? `${getAgentMode(state.agentMode).label} mode is always read only`
        : 'Your computer enforces this, not the model'
      : `Not enforced: ${sandbox?.reason || 'no sandbox found on this computer.'}`,
    items: modal.items.map((o) => ({
      left: `${dot(o.active)}${title(o.label.padEnd(17), o.active)} ${fg(theme.textMuted)}${o.desc}`,
      right: '',
    })),
  };
}

/** Draws the open menu over the rows behind it. Clicks outside its card close it. */
function overlayModal(screenRows, state, cols, rows, theme) {
  const modal = state.modal;
  const modalW = Math.min(78, Math.max(20, cols - 4));
  const innerW = modalW - 4;
  const mBg = theme.bgPanel;
  const edge = fg(theme.borderActive);
  const { title, subtitle, items, footer, close = 'esc to close' } = modalContent(state, theme, innerW);
  const inCard = (body, rowBg = mBg) => `${bg(mBg)}${edge}│${bg(rowBg)} ${body}${bg(rowBg)} ${bg(mBg)}${edge}│${RESET}`;
  const still = (line) => hit('noop', line);
  const rule = (left, right, fill = edge) => fillRow(`${edge}${left}${fill}${'─'.repeat(Math.max(1, modalW - 2))}${edge}${right}`, modalW, mBg);

  const name = ` ${truncateAnsi(title, Math.max(4, modalW - 9))} `;
  const card = [
    `${still(`${bg(mBg)}${edge}╭${fg(theme.primary)}${BOLD}${name}${NO_BOLD}${edge}${'─'.repeat(Math.max(1, modalW - visibleWidth(name) - 5))}`)}${hit('close', `${bg(mBg)}${fg(theme.textMuted)} ✕ `)}${bg(mBg)}${edge}╮${RESET}`,
    still(inCard(fillRow(`${fg(theme.textMuted)}${truncateAnsi(subtitle, innerW)}`, innerW, mBg))),
    still(rule('├', '┤', fg(theme.border))),
  ];
  const size = Math.min(16, Math.max(1, rows - 8), Math.max(1, items.length));
  const top = listTop(modal, items.length, size);
  if (!items.length) card.push(still(inCard(fillRow(`${fg(theme.textDim)}Nothing found`, innerW, mBg))));
  for (let i = top; i < Math.min(items.length, top + size); i += 1) {
    const rowBg = i === modal.index ? theme.bgHighlight : mBg;
    card.push(hit(`row:${i}`, inCard(lrRow(items[i].left, items[i].right, innerW, rowBg), rowBg)));
  }
  const more = items.length - top - size;
  card.push(
    still(rule('├', '┤', fg(theme.border))),
    (footer ? (line) => line : still)(inCard(lrRow(footer ?? `${fg(theme.textDim)}Click, or ↑↓ and enter`, `${fg(theme.textDim)}${more > 0 ? `${more} more ↓` : close}`, innerW, mBg))),
    still(rule('╰', '╯')),
  );

  const topRow = Math.max(0, Math.floor((rows - 1 - card.length) / 2));
  const leftCol = Math.max(0, Math.floor((cols - modalW) / 2));
  const dimBg = bg(blendHex(theme.bg, '#000000', 0.35));
  const out = [...screenRows];
  reveal(card, state.enter?.menu ? state.enter.at : 0, { ...theme, bg: mBg }).slice(0, rows - 1 - topRow).forEach((line, r) => {
    out[topRow + r] = `${dimBg}${' '.repeat(leftCol)}${line}${dimBg}${' '.repeat(Math.max(0, cols - leftCol - modalW))}${RESET}`;
  });
  return out;
}

function renderStatusBar(state, cols, theme) {
  const barBg = theme.bgElevated;

  if (state.leaderActive) {
    const keysBg = blendHex(theme.primary, theme.bg, 0.82);
    const keys = Object.entries(CTRL_X_KEYS)
      .map(([k, cmd]) => hit(`key:${k}`, `${fg(theme.primary)}${BOLD}${k}${NO_BOLD} ${fg(theme.text)}${cmd.slice(1)}`))
      .join('  ');
    return lrRow(` ${fg(theme.textMuted)}Now press  ${keys}`, `${fg(theme.textMuted)}esc `, cols, keysBg);
  }

  const right = [
    hit('cmd:/help', `${fg(theme.primary)} Commands `),
    cols >= 72 ? hit('cmd:/theme', `${fg(theme.textMuted)} Colors `) : '',
    cols >= 90 && state.version ? `${fg(theme.textDim)} v${state.version} ` : '',
  ].join('');
  if (state.toast) return lrRow(` ${fg(theme.logoBright)}${BOLD}${cleanText(state.toast)}${NO_BOLD}`, right, cols, barBg);

  const branch = state.workspace?.branch ? `  ${fg(theme.secondary)}${cleanText(state.workspace.branch)}` : '';
  const changed = state.workspace?.modifiedFiles?.length || 0;
  const changes = changed ? ` ${hit('cmd:/diff', `${fg(theme.warning)} ${changed} changed `)}` : '';
  return lrRow(` ${fg(theme.textMuted)}${shortenPath(state.cwd)}${branch}${changes}`, right, cols, barBg);
}

/* ---------------- Screens ---------------- */

const STARTERS = [
  ['Explain this project', `say:${encodeURIComponent('Explain what this project does and how it is organized.')}`],
  ['Run and fix tests', `say:${encodeURIComponent('Run the tests and fix what fails.')}`],
];

/** Lays buttons out in centered rows that fit `width`. */
function buttonRows(buttons, width, theme) {
  const rows = [[]];
  for (const [label, action] of buttons) {
    const used = rows.at(-1).reduce((n, b) => n + visibleWidth(b) + 2, 0);
    if (used && used + visibleWidth(label) + 2 > width) rows.push([]);
    rows.at(-1).push(button(label, action, theme, theme.bg));
  }
  return rows.flatMap((row, i) => [...(i ? [''] : []), row.join('  ')]);
}

/** What to do when nothing can answer yet. Clicking a row copies its command. */
function setupRows(width, theme) {
  const rows = SETUP_CHOICES.map((c) =>
    hit(
      `setup:${c.id}`,
      lrRow(
        ` ${fg(theme.logoBright)}${BOLD}${c.name.padEnd(13)}${NO_BOLD}${fg(theme.textMuted)}Needs ${c.need}`,
        `${fg(theme.primary)}Copy command `,
        width,
        theme.bgElevated,
      ),
    ),
  );
  return [...rows, '', button('Check again', 'check', theme, theme.bg, theme.accent)];
}

/** The wordmark. `clock` sends a band of light across it now and then. */
function logoRows(W, theme, clock) {
  const rows = W >= 62 ? LOGO_FULL : LOGO_COMPACT;
  const beam = clock === undefined ? -100 : ((clock % 9000) / 1100) * (rows[0].join('').length + 24) - 12;
  return rows.map(([a, b], r) => {
    let ink = '';
    const letters = [...`${a}${b}`].map((ch, i) => {
      const light = Math.max(0, 1 - Math.abs(i + r * 1.5 - beam) / 7);
      const next = fg(blendHex(i < a.length ? theme.logoMuted : theme.logoBright, i < a.length ? theme.logoBright : theme.primary, Math.round(light * 6) / 6));
      const out = next === ink ? ch : `${next}${ch}`;
      ink = next;
      return out;
    });
    return `${BOLD}${letters.join('')}${NO_BOLD}`;
  });
}

function renderHome(state, W, bodyH, theme) {
  const composerW = Math.min(86, Math.max(20, W - 4));
  const composerLeft = Math.floor((W - composerW) / 2);
  const composer = renderComposerBox(state, composerW, theme, { isHome: true });
  // Until the first check finishes, a running Ollama has not been seen, so do not claim that nothing is set up.
  const ready = Object.entries(state.availability || {}).filter(([id, ok]) => ok && id !== 'auto');
  const needsSetup = state.hydrated !== false && !ready.length;

  const last = folderChats(state).find((s) => s.id !== state.session.id);
  const sentence = (words, color) => wrapPlainText(words, composerW).map((line) => `${fg(color)}${line}`);
  const starters = [
    ...(last ? [['Continue last chat', `session:${last.id}`]] : []),
    ...(state.workspace?.modifiedFiles?.length ? [['Check my changes', 'cmd:/review']] : []),
    ...STARTERS,
    ...(ready.length > 1 ? [['Race your agents', `fill:${encodeURIComponent('/race ')}`]] : []),
  ];
  const below = needsSetup
    ? setupRows(composerW, theme)
    : [...buttonRows(starters, composerW, theme), '', ...sentence('Click anything here, or type / for commands and @ to add a file', theme.textDim)];

  const tagline = needsSetup
    ? sentence('Connect a model to start. Any one of these is enough.', theme.warning)
    : sentence('Say what you want changed. It edits the code in this folder.', theme.textMuted);
  const head = [...logoRows(W, theme, state.clock), '', ...tagline, ''];

  // The list opens below the box, in place of the suggestions, so the box stays still while typing.
  const list = renderAutocompletePopover(state, composerW, theme, Math.max(0, bodyH - composer.rows.length));
  const tail = list.length ? list : ['', ...below];
  while (head.length && head.length + composer.rows.length + tail.length > bodyH) head.shift();
  const roomy = bodyH - head.length - composer.rows.length;
  const topPad = Math.max(0, Math.min(Math.floor((roomy - below.length - 1) / 2), roomy - tail.length));

  // The map shows around a clear area that is as wide as the box, so nothing written here has lines behind it.
  const content = [
    ...head.map((line) => centered(line, composerW, theme.bg)),
    ...composer.rows,
    ...tail.map((line) => (list.length ? line : centered(line, composerW, theme.bg))),
  ];
  const right = composerLeft + composerW;
  const [from, to] = [Math.max(0, composerLeft - 2), Math.min(W, right + 2)];
  const map = drawTerrain({
    cols: W,
    rows: bodyH,
    hills: projectHills(state.fileIndex, state.workspace?.modifiedFiles),
    clock: state.clock,
    rise: state.rise,
    pointer: state.pointer,
    keepOut: { left: from, right: to, top: topPad - 1, bottom: topPad + content.length },
    theme,
  });
  const gap = (width) => `${bg(theme.bg)}${' '.repeat(width)}`;
  const lines = [];
  for (let r = 0; r < bodyH; r += 1) {
    const line = content[r - topPad];
    const clear = r >= topPad - 1 && r <= topPad + content.length;
    lines.push(
      clear
        ? `${map.span(r, 0, from)}${gap(composerLeft - from)}${fillRow(line ?? '', composerW, theme.bg)}${gap(to - right)}${map.span(r, to, W)}`
        : map.span(r, 0, W),
    );
  }
  return {
    lines,
    cursor: { row: topPad + head.length + composer.cursorLineIdx + 1, col: Math.min(W, composerLeft + composer.cursorColOffset + 1) },
    maxScroll: 0,
  };
}

function renderChat(state, W, bodyH, theme) {
  const sideW = state.sidebarOpen && W >= 104 ? Math.min(34, Math.floor(W * 0.27)) : 0;
  const mainW = W - sideW;
  const contentW = mainW - 2;
  const headerBg = theme.bgElevated;
  const menu = [
    ['New chat', 'cmd:/new'],
    ...(W >= 64 ? [['Chats', 'cmd:/chats']] : []),
    ...(W >= 104 ? [[state.sidebarOpen ? 'Hide panel' : 'Show panel', 'cmd:/sidebar']] : []),
  ];
  const header = lrRow(
    ` ${fg(theme.primary)}${BOLD}◆${NO_BOLD} ${fg(theme.logoBright)}${chatTitle(state.session)}`,
    `${menu.map(([label, action]) => button(label, action, theme, headerBg, theme.textMuted)).join(' ')} `,
    W,
    headerBg,
  );

  const mainH = bodyH - 1;
  const composer = renderComposerBox(state, contentW, theme);
  const list = renderAutocompletePopover(state, contentW, theme, mainH - composer.rows.length - 3);
  const waiting = (state.queued || []).slice(0, 3).map((text, i) =>
    lrRow(
      ` ${fg(theme.textDim)}Next: ${fg(theme.textMuted)}${cleanText(text).replace(/\n/g, ' ')}`,
      `${i === 2 && state.queued.length > 3 ? `${fg(theme.textDim)}and ${state.queued.length - 3} more ` : ''}${button('Edit', `unqueue:${i}`, theme, theme.bg, theme.textMuted)} `,
      mainW,
      theme.bg,
    ),
  );
  const streamH = Math.max(1, mainH - composer.rows.length - list.length - waiting.length - 1);
  const stream = renderMessageStream(state.session.messages, contentW, theme, state);
  const maxScroll = Math.max(0, stream.length - streamH);
  const scroll = Math.max(0, Math.min(state.scrollOffset || 0, maxScroll));
  const start = Math.max(0, stream.length - streamH - scroll);

  const main = stream.slice(start, start + streamH).map((line) => fillRow(` ${line}`, mainW, theme.bg));
  // Below a short chat the ground goes on. A longer one leaves no room, and the map moves to the side panel.
  const open = streamH - main.length;
  const ground = open >= Math.max(MIN_MAP_ROWS, streamH * 0.3)
    ? chatMap(state, theme, { cols: mainW, rows: streamH, max: CHAT_PLACES.length, places: CHAT_PLACES, horizon: main.length + 1, scale: Math.min(1, streamH / 32) })
    : null;
  while (main.length < streamH) main.push(ground ? ground.span(main.length, 0, mainW) : fillRow('', mainW, theme.bg));
  main.push(scroll > 0 ? centered(button('↓ Jump to latest', 'bottom', theme, theme.bg, theme.primary), mainW, theme.bg) : fillRow('', mainW, theme.bg));
  main.push(...list.map((line) => fillRow(` ${line}`, mainW, theme.bg)), ...waiting);
  const composerRow = 1 + main.length;
  main.push(...composer.rows.map((line) => fillRow(` ${line}`, mainW, theme.bg)));

  const side = sideW ? renderSidebar(state, sideW, mainH, theme, !ground) : [];
  const lines = [header];
  for (let r = 0; r < mainH; r += 1) lines.push(`${main[r]}${side[r] ?? ''}`);
  return {
    lines,
    cursor: { row: composerRow + composer.cursorLineIdx + 1, col: Math.min(mainW, composer.cursorColOffset + 2) },
    maxScroll,
  };
}

/**
 * Draws the whole screen. Returns `rows` lines, the cursor (or null), the click zones
 * (`{ row, from, to, action }`, 1-based like mouse reports) and how far the chat can scroll.
 */
export function renderScreen(state, cols = 120, rows = 36) {
  const W = Math.max(24, cols);
  const H = Math.max(10, rows);
  const theme = getTheme(state.previewThemeId || state.themeId);
  const drawMessage = (msg, id, width) => renderSingleMessage(msg, id, false, width, theme, state);
  const screen = state.view
    ? renderView(state, W, H - 1, theme, drawMessage)
    : (state.session?.messages?.length ? renderChat : renderHome)(state, W, H - 1, theme);
  const opening = state.enter && !state.enter.menu ? state.enter.at : 0;
  let lines = [...reveal(screen.lines, opening, theme), renderStatusBar(state, W, theme)];
  if (state.modal) lines = overlayModal(lines.map(dropHits), state, W, H, theme);

  const zones = [];
  const hoverBg = blendHex(theme.primary, theme.bg, 0.68);
  lines = lines.map((line, i) => {
    const row = takeHits(line, i + 1, { mouse: state.mouse, hoverBg });
    zones.push(...row.zones);
    return row.line;
  });
  return { lines, cursor: state.modal ? null : screen.cursor, zones, maxScroll: screen.maxScroll };
}
