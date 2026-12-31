/**
 * Full-screen terminal app: state, keys, clicks and slash commands.
 *
 * The first frame paints from synchronous state. Git status, the file index, rules, hooks and Ollama
 * models load right after. `schedulePaint` caps redraws at 60 a second during fast replies.
 */
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { detectSandboxBackend } from '../../shared/command-sandbox.mjs';
import {
  LIFECYCLE_HOOK_EVENTS,
  inspectWorkspaceHooks,
  loadLifecycleHooks,
} from '../../shared/lifecycle-hooks.mjs';
import { onSavedDataProblem } from '../../shared/saved-data.mjs';
import {
  AGENT_MODES,
  cleanText,
  loadTuiConfig,
  PROVIDER_NAMES,
  SAFETY,
  saveTuiConfig,
  THEME_LIST,
} from './themes.mjs';
import {
  applyChange,
  openSnapshots,
  checkProviderAvailability,
  collectReviewDiff,
  copyToClipboard,
  createNewSession,
  exportSessionMarkdown,
  extractLastCodeBlock,
  extractMentionedFiles,
  fuzzyFilter,
  indexWorkspaceFilesAsync,
  findSession,
  inspectWorkspaceStatus,
  listOllamaModels,
  loadSavedSessions,
  modelChoices,
  parseModelFlag,
  pickRacers,
  PROVIDER_IDS,
  providerLimit,
  resolveProviderChoice,
  rememberNativeSession,
  runInstantLocalReview,
  runSandboxedInlineShell,
  runStreamingTurn,
  stepQuestion,
  saveSession,
  SETUP_CHOICES,
  setupHint,
} from './engine.mjs';
import { expandSlashCommand, listSlashCommands } from './commands.mjs';
import { codeBlocks } from './markdown.mjs';
import {
  chatTitle,
  CTRL_X_KEYS,
  folderChats,
  offsetAtColumn,
  renderScreen,
  SLASH_COMMANDS,
} from './render.mjs';
import { placeOf } from './terrain.mjs';
import { canMove, changePatch, changeRows, ENTER_MS, FINISH_MS, parseDiff, pickedLines, reviewNotesPrompt, TIMELINE_MS } from './views.mjs';

// 1000: clicks and wheel. 1003: movement, for highlighting what is under the pointer. 1006: exact positions.
const MOUSE_ON = '\x1b[?1000h\x1b[?1003h\x1b[?1006h';
const MOUSE_OFF = '\x1b[?1003l\x1b[?1000l\x1b[?1006l';
// Own screen, whole pastes, and no line wrapping, so a character drawn wider than expected cannot break the layout.
// 1004: says when the window comes to the front or leaves it. 22t and 23t: keep the window's title, and give it back.
const SCREEN_ON = '\x1b[?1049h\x1b[?2004h\x1b[?1004h\x1b[?7l\x1b[22;2t\x1b[2J';
const SCREEN_OFF = `${MOUSE_OFF}\x1b[?1004l\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\x1b[23;2t\x1b[?1049l`;

const TICK_MS = 80;
const FRAME_MS = 33; // while something opens or finishes
/** The map stands still after this long without a key or a mouse move, so an open window costs nothing. */
const IDLE_MS = 30_000;
/** A reply that took at least this long is worth a notice when another window is in front. */
const NOTICE_MS = 5000;
const SHOWS_NOTICES = ['iTerm.app', 'ghostty', 'WezTerm'].includes(process.env.TERM_PROGRAM);
const SHOWS_PROGRESS = ['ghostty', 'WezTerm'].includes(process.env.TERM_PROGRAM);

const REVIEW_PROMPT = 'Review my uncommitted changes for bugs, regressions, security problems and missing edge cases. Report only real issues, each with its file:line and a short fix. Do not change any files.';

/** The key that lets this terminal select text while an app is using the mouse. */
const SELECT_KEY = { Apple_Terminal: 'Fn', 'iTerm.app': 'Option' }[process.env.TERM_PROGRAM] || 'Shift';

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function quickSessionTitle(text) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  return cleaned.length > 44 ? `${cleaned.slice(0, 43)}…` : cleaned || 'Session';
}

/** Parses raw stdin Buffer chunks into normalized key/paste/mouse events. */
export function parseInputChunk(buf) {
  const str = buf.toString('utf8');
  const events = [];
  let i = 0;

  while (i < str.length) {
    // Bracketed paste: \x1b[200~ ... \x1b[201~
    if (str.startsWith('\x1b[200~', i)) {
      const end = str.indexOf('\x1b[201~', i + 6);
      if (end >= 0) {
        events.push({ type: 'paste', text: str.slice(i + 6, end) });
        i = end + 6;
        continue;
      }
      events.push({ type: 'paste', text: str.slice(i + 6) });
      break;
    }

    // SGR mouse events: \x1b[<btn;x;yM or m
    if (str.startsWith('\x1b[<', i)) {
      const m = str.slice(i).match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
      if (m) {
        const btn = Number(m[1]) & ~28; // shift, option and ctrl do not change what a click does
        const at = { x: Number(m[2]), y: Number(m[3]) };
        if (btn === 64) events.push({ type: 'wheel', delta: 3 });
        else if (btn === 65) events.push({ type: 'wheel', delta: -3 });
        else if (btn === 0 && m[4] === 'M') events.push({ type: 'click', ...at }); // the release (`m`) is ignored
        else if (btn === 32) events.push({ type: 'drag', ...at });
        else if (btn === 35) events.push({ type: 'move', ...at });
        i += m[0].length;
        continue;
      }
    }

    // CSI escape sequences
    if (str[i] === '\x1b' && str[i + 1] === '[') {
      const m = str.slice(i).match(/^\x1b\[([0-9;?]*)([A-Za-z~])/);
      if (m) {
        const params = m[1];
        const code = m[2];
        const shift = params === '1;2' ? { shift: true } : {};
        if (code === 'A') events.push({ type: 'key', name: 'up', ...shift });
        else if (code === 'B') events.push({ type: 'key', name: 'down', ...shift });
        else if ((code === 'I' || code === 'O') && !params) events.push({ type: 'focus', on: code === 'I' });
        else if (code === 'C') events.push({ type: 'key', name: 'right' });
        else if (code === 'D') events.push({ type: 'key', name: 'left' });
        else if (code === 'H') events.push({ type: 'key', name: 'home' });
        else if (code === 'F') events.push({ type: 'key', name: 'end' });
        else if (code === 'Z') events.push({ type: 'key', name: 'shift+tab' });
        else if (code === '~') {
          if (params === '3') events.push({ type: 'key', name: 'delete' });
          else if (params === '5') events.push({ type: 'key', name: 'pageup' });
          else if (params === '6') events.push({ type: 'key', name: 'pagedown' });
          else if (params === '1' || params === '7') events.push({ type: 'key', name: 'home' });
          else if (params === '4' || params === '8') events.push({ type: 'key', name: 'end' });
        } else if (code === 'u' && params === '13;2') {
          events.push({ type: 'key', name: 'newline' });
        }
        i += m[0].length;
        continue;
      }
    }

    // Alt combos
    if (str[i] === '\x1b' && i + 1 < str.length) {
      const next = str[i + 1];
      if (next === '\r' || next === '\n') {
        events.push({ type: 'key', name: 'newline' });
        i += 2;
        continue;
      }
      if (next === '\x7f' || next === '\b') {
        events.push({ type: 'key', name: 'alt+backspace' });
        i += 2;
        continue;
      }
      if (next === 'b' || next === 'f') {
        events.push({ type: 'key', name: `alt+${next}` });
        i += 2;
        continue;
      }
      if (next === 'O' && i + 2 < str.length) {
        const ch = str[i + 2];
        if (ch === 'H') events.push({ type: 'key', name: 'home' });
        else if (ch === 'F') events.push({ type: 'key', name: 'end' });
        i += 3;
        continue;
      }
    }

    const code = str.charCodeAt(i);
    if (code === 0x1b) {
      events.push({ type: 'key', name: 'escape' });
      i += 1;
      continue;
    }
    if (code === 0x0d) {
      events.push({ type: 'key', name: 'enter' });
      i += 1;
      continue;
    }
    if (code === 0x0a) {
      events.push({ type: 'key', name: 'newline' });
      i += 1;
      continue;
    }
    if (code === 0x09) {
      events.push({ type: 'key', name: 'tab' });
      i += 1;
      continue;
    }
    if (code === 0x7f || code === 0x08) {
      events.push({ type: 'key', name: 'backspace' });
      i += 1;
      continue;
    }
    if (code >= 1 && code <= 26) {
      const letter = String.fromCharCode(code + 96);
      events.push({ type: 'key', name: `ctrl+${letter}` });
      i += 1;
      continue;
    }

    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    if (cp >= 0x20) {
      events.push({ type: 'char', text: ch });
    }
    i += ch.length;
  }

  return events;
}

/**
 * Splits input into what can be read now and an escape sequence or paste that has only partly arrived.
 * Without this, half a mouse report reads as Esc plus stray letters, and a long paste is sent line by line.
 */
export function splitIncomplete(str) {
  const paste = str.lastIndexOf('\x1b[200~');
  // eslint-disable-next-line no-control-regex
  const at = paste >= 0 && !str.includes('\x1b[201~', paste) ? paste : str.search(/\x1b(?:\[[<\d;?]*)?$/);
  return at < 0 ? [str, ''] : [str.slice(0, at), str.slice(at)];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** The cursor positions one visible character before and after `pos`, so an emoji moves and deletes as one. */
const before = (text, pos) => pos - ([...graphemes.segment(text.slice(Math.max(0, pos - 64), pos))].at(-1)?.segment.length || 0);
const after = (text, pos) => pos + ([...graphemes.segment(text.slice(pos, pos + 64))][0]?.segment.length || 0);

/** The cursor position one line up (`-1`) or down (`1`) in a message with several lines, or null at its edge. */
function lineMove(text, pos, step) {
  const start = text.lastIndexOf('\n', pos - 1) + 1;
  const end = text.indexOf('\n', pos);
  if (step < 0 ? start === 0 : end < 0) return null;
  const from = step < 0 ? text.lastIndexOf('\n', start - 2) + 1 : end + 1;
  const stop = step < 0 ? start - 1 : text.indexOf('\n', from);
  return Math.min(from + pos - start, stop < 0 ? text.length : stop);
}

/**
 * Synchronous <2ms state factory so Frame 1 hits the terminal IMMEDIATELY without
 * waiting on git subprocesses or filesystem walks.
 */
export function createFastInitialState(opts = {}) {
  const cwd = resolve(opts.cwd || process.cwd());
  const cfg = loadTuiConfig();
  const resolved = resolveProviderChoice(
    opts.provider || cfg.provider,
    opts.model || (opts.provider && opts.provider !== cfg.provider ? '' : cfg.model),
  );
  const availability = checkProviderAvailability();
  const saved = loadSavedSessions();
  const resumed = opts.session || opts.continue ? findSession({ id: opts.session, cwd }, saved) : null;
  const session = resumed || createNewSession(cwd, 'New session');

  return {
    cwd,
    version: opts.version || '',
    hydrated: false,
    themeId: opts.theme || cfg.theme || 'skimp-obsidian',
    previewThemeId: null,
    provider: resolved.provider,
    model: resolved.model,
    contextWindow: resolved.contextWindow,
    agentMode: opts.agent || cfg.agentMode || 'build',
    sandboxMode: opts.sandbox || cfg.sandboxMode || 'workspace-write',
    allowNetwork: opts.network !== undefined ? Boolean(opts.network) : Boolean(cfg.allowNetwork),
    sidebarOpen: cfg.sidebarOpen !== false,
    showDetails: Boolean(cfg.showDetails),
    showThinking: Boolean(cfg.showThinking),
    showSecrets: Boolean(cfg.showSecrets),
    motion: cfg.motion !== false,
    clock: undefined, // time on the map, in milliseconds. Undefined holds everything still
    rise: 1,
    pointer: null,
    heat: {}, // how warm each folder is on the map, 0 to 1, from the agent's steps in it
    working: null, // `{ folder, file }` of the step that ran last, while a reply is running
    enter: null, // `{ at, menu }` when a screen or menu opened
    finished: null, // `{ msg, at }` of the reply that ended last
    focused: true,
    activity: [], // characters received in each moment of the running reply
    view: null, // the screen over the chat: changes, race or timeline (views.mjs)
    notes: [], // left on changed lines, until they are sent
    undone: [], // changes taken back on the review screen, newest last
    lastRace: null,
    flipped: { thinking: new WeakSet(), tools: new WeakSet() }, // messages opened or closed by a click
    mouseOn: cfg.mouse !== false,
    mouse: null,
    input: '',
    cursorPos: 0,
    // Messages sent earlier in this folder, newest first.
    inputHistory: [...new Set(
      [session, ...saved.filter((s) => s.id !== session.id && s.cwd === cwd)].flatMap((s) =>
        s.messages.filter((m) => m.role === 'user').map((m) => m.label || m.content).reverse(),
      ),
    )].slice(0, 60),
    historyIdx: -1,
    queued: [],
    commands: SLASH_COMMANDS,
    historySearch: null,
    scrollOffset: 0,
    busy: false,
    busySince: 0,
    spinnerFrame: 0,
    leaderActive: false,
    toast: '',
    modal: null,
    autocomplete: null,
    session,
    sessions: [session, ...saved.filter((s) => s.id !== session.id)],
    workspace: {
      branch: '',
      modifiedFiles: [],
      sandbox: detectSandboxBackend(),
      rules: [],
      hooksCount: 0,
      hooksProblem: '',
      memoryPresent: false,
    },
    availability,
    fileIndex: [],
  };
}

/** Hydrates git status, async file index, rules, and hooks cleanly in the background. */
export async function hydrateTuiState(state) {
  const [workspace, fileIndex] = await Promise.all([
    inspectWorkspaceStatus(state.cwd),
    indexWorkspaceFilesAsync(state.cwd, 4000),
    listOllamaModels(),
  ]);
  state.availability = checkProviderAvailability();
  state.workspace = workspace;
  state.fileIndex = fileIndex;
  const builtIn = new Set(SLASH_COMMANDS.flatMap((c) => [c.cmd, c.alias]));
  state.commands = [
    ...SLASH_COMMANDS,
    ...listSlashCommands(state.cwd)
      .filter((c) => !builtIn.has(`/${c.name}`))
      .map((c) => ({ group: 'Yours', cmd: `/${c.name}`, key: '', desc: c.description, name: c.name, body: c.body })),
  ];
  state.hydrated = true;
  return state;
}

/** Full hydrated state builder (used by tests & programmatic callers). */
export async function createInitialTuiState(opts = {}) {
  const state = createFastInitialState(opts);
  await hydrateTuiState(state);
  return state;
}

/** How long the keyboard has to be quiet before y or n answers a question that just came up. */
const QUIET_MS = 500;

export async function launchTui(opts = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('SkimpCode interactive TUI requires a TTY. Use `skimpcode exec "..."` or `skimpcode review` in non-interactive shells.');
    return 1;
  }

  const state = createFastInitialState(opts);
  let running = true;
  let activeAbort = null;
  let toastTimer = null;
  let leaderTimer = null;
  let lastCtrlC = 0;
  let lastSelectHint = 0;
  let quietSince = 0; // when a question came up, or the last key that was no answer to it
  let lastFrameLines = [];
  let zones = [];
  let shown = { session: null, cols: 0, rows: 0, maxScroll: 0 };
  let keepPlace = false;
  let spinInterval = null;
  let gitRefreshInterval = null;

  // 60fps coalesced frame scheduler
  let paintTimer = null;
  let paintForcePending = false;
  let lastPaintAt = 0;
  let shownTitle = '';
  let lastInputAt = Date.now();

  const persistCurrentSession = () => {
    state.session.updatedAt = new Date().toISOString();
    const rest = state.sessions.filter((s) => s.id !== state.session.id);
    state.sessions = [state.session, ...rest];
    if (state.session.messages.length > 0) saveSession(state.session);
  };

  /** Starts something that moves for `ms`. Returns its start time, or 0 when nothing should move: then it is drawn as it ends. */
  let movingUntil = 0;
  const animate = (ms) => {
    if (!canMove(state)) return 0;
    movingUntil = Math.max(movingUntil, Date.now() + ms);
    return Date.now();
  };

  /** Notices a screen or menu that was not there in the last frame. Going back from a screen to the chat is instant. */
  let opened = { screen: null, menu: null };
  const noticeOpening = () => {
    const now = { screen: state.view || (state.session.messages.length ? state.session : null), menu: state.modal };
    const menu = Boolean(now.menu && now.menu !== opened.menu);
    const back = Boolean(opened.screen?.kind) && !state.view;
    if (menu || (now.screen && now.screen !== opened.screen && !back)) state.enter = { at: animate(ENTER_MS), menu };
    opened = now;
  };

  const paintNow = (forceFull = false) => {
    if (!running) return;
    if (paintTimer) {
      clearTimeout(paintTimer);
      paintTimer = null;
    }
    const doFull = forceFull || paintForcePending;
    paintForcePending = false;
    lastPaintAt = Date.now();
    noticeOpening();

    const cols = process.stdout.columns || 120;
    const rows = process.stdout.rows || 36;
    let frame = renderScreen(state, cols, rows);
    // New text at the bottom must not push away what is being read further up.
    const same = shown.session === state.session && shown.cols === cols && shown.rows === rows;
    const grew = same ? frame.maxScroll - shown.maxScroll : 0;
    if (grew !== 0 && (state.scrollOffset > 0 || keepPlace)) {
      state.scrollOffset = Math.max(0, state.scrollOffset + grew);
      frame = renderScreen(state, cols, rows);
    }
    keepPlace = false;
    state.scrollOffset = Math.min(state.scrollOffset, frame.maxScroll);
    shown = { session: state.session, cols, rows, maxScroll: frame.maxScroll };
    zones = frame.zones;
    const { lines, cursor } = frame;

    let out = '\x1b[?2026h\x1b[?25l';
    for (let r = 0; r < rows; r += 1) {
      const line = lines[r] ?? '';
      if (doFull || lastFrameLines[r] !== line) {
        out += `\x1b[${r + 1};1H${line}`;
      }
    }
    lastFrameLines = lines;

    if (cursor && !state.modal) {
      out += `\x1b[${cursor.row};${cursor.col}H\x1b[?25h`;
    }
    out += '\x1b[?2026l';
    const title = `${state.busy ? '● ' : ''}${chatTitle(state.session)} · SkimpCode`;
    if (title !== shownTitle) out += `\x1b]2;${title}\x07`;
    shownTitle = title;
    process.stdout.write(out);
    if (Date.now() < movingUntil + FRAME_MS) paintTimer = setTimeout(paintNow, FRAME_MS); // the last one is past the end
  };

  /** Coalesces rapid bursts (SSE deltas, large pastes) to max 60fps while staying instant for keypresses. */
  const schedulePaint = (forceFull = false) => {
    if (!running) return;
    if (forceFull) paintForcePending = true;
    const since = Date.now() - lastPaintAt;
    if (since >= 16) {
      paintNow(forceFull);
      return;
    }
    if (!paintTimer) {
      paintTimer = setTimeout(() => paintNow(false), Math.max(1, 16 - since));
    }
  };

  const showToast = (msg, ms = 2600) => {
    state.toast = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = '';
      schedulePaint();
    }, ms);
    schedulePaint();
  };

  const refreshAutocomplete = () => {
    if (state.modal || state.historySearch) {
      state.autocomplete = null;
      return;
    }
    const typed = state.input.slice(0, state.cursorPos);
    if (state.input.startsWith('/') && !state.input.includes(' ') && !state.input.includes('\n')) {
      const q = state.input.slice(1).toLowerCase();
      // Best match first: what was typed, then other names, then descriptions.
      const rank = (c) => (c.cmd.startsWith(`/${q}`) ? 0 : c.alias?.startsWith(`/${q}`) ? 1 : c.cmd.includes(q) ? 2 : c.desc.toLowerCase().includes(q) ? 3 : 4);
      const items = state.commands.filter((c) => rank(c) < 4).sort((a, b) => rank(a) - rank(b));
      if (items.length) {
        const prevIdx = state.autocomplete?.kind === 'slash' ? state.autocomplete.index : 0;
        state.autocomplete = { kind: 'slash', query: q, items, index: Math.min(prevIdx, items.length - 1) };
        return;
      }
    }
    const atMatch = typed.match(/(?:^|\s)@([A-Za-z0-9._/\\-]*)$/);
    if (atMatch) {
      const q = atMatch[1];
      const items = fuzzyFilter(state.fileIndex, q, (x) => x, 10);
      if (items.length) {
        const prevIdx = state.autocomplete?.kind === 'file' ? state.autocomplete.index : 0;
        state.autocomplete = {
          kind: 'file',
          query: q,
          tokenStart: state.cursorPos - q.length - 1,
          items,
          index: Math.min(prevIdx, items.length - 1),
        };
        return;
      }
    }
    state.autocomplete = null;
  };

  /** Changes the message being written. */
  const setInput = (text, cursor = text.length) => {
    state.input = text;
    state.cursorPos = cursor;
    state.historyIdx = -1;
    refreshAutocomplete();
    schedulePaint();
  };

  const openModal = (kind) => {
    state.autocomplete = null;
    state.leaderActive = false;
    state.historySearch = null;
    if (kind === 'palette') {
      state.modal = { kind: 'palette', query: '', items: [...state.commands], index: 0 };
    } else if (kind === 'themes') {
      const idx = Math.max(0, THEME_LIST.findIndex((t) => t.id === state.themeId));
      state.modal = { kind: 'themes', index: idx, originalThemeId: state.themeId };
      state.previewThemeId = THEME_LIST[idx].id;
    } else if (kind === 'models') {
      const choices = modelChoices();
      const items = [...choices.filter((m) => state.availability[m.provider]), ...choices.filter((m) => !state.availability[m.provider])];
      const idx = Math.max(0, items.findIndex((m) => m.provider === state.provider && (m.model === state.model || m.provider === 'auto')));
      state.modal = { kind: 'models', items, index: idx };
    } else if (kind === 'sessions') {
      const items = folderChats(state);
      state.modal = { kind: 'sessions', items, index: Math.max(0, items.findIndex((s) => s.id === state.session.id)) };
    } else if (kind === 'mode') {
      state.modal = { kind: 'mode', items: AGENT_MODES, index: Math.max(0, AGENT_MODES.findIndex((m) => m.id === state.agentMode)) };
    } else if (kind === 'sandbox') {
      const items = [
        ...Object.entries(SAFETY).map(([id, { label, desc }]) => ({ id, label, desc, active: state.sandboxMode === id })),
        {
          id: 'toggle-net',
          label: `Internet: ${state.allowNetwork ? 'on' : 'off'}`,
          desc: 'For commands it runs. Claude Code is always on',
          active: state.allowNetwork,
        },
      ];
      state.modal = { kind: 'sandbox', items, index: Math.max(0, items.findIndex((o) => o.active)) };
    }
    paintNow(true);
  };

  const closeModal = (revertPreview = true) => {
    if (revertPreview && state.modal?.kind === 'themes') {
      state.previewThemeId = null;
    }
    state.modal = null;
    paintNow(true);
  };

  /** Steps an agent waits for a yes on, oldest first. The first one is on the screen. */
  const asks = [];
  const showStep = () => {
    if (state.modal?.kind === 'ask' && state.modal === asks[0]) return;
    if (state.modal) closeModal(true);
    state.modal = asks[0] ?? null;
    state.leaderActive = false;
    state.autocomplete = null;
    quietSince = Date.now();
    if (state.modal && running) process.stdout.write('\x07');
    paintNow(true);
  };
  const askStep = (question) => new Promise((done) => {
    const step = { kind: 'ask', items: [], index: 0, ...stepQuestion(question), done };
    asks.push(step);
    question.signal.addEventListener('abort', () => answerStep(step, 'deny'), { once: true });
    showStep();
  });
  const answerStep = (step, answer) => {
    const at = asks.indexOf(step);
    if (at < 0) return;
    asks.splice(at, 1);
    step.done(answer);
    if (state.modal === step) state.modal = null;
    showStep();
  };

  const pushSystemMarkdown = (markdown, tone = 'info', buttons = []) => {
    state.session.messages.push({ role: 'system', content: markdown, tone, buttons, time: nowTime() });
    state.scrollOffset = 0;
    schedulePaint();
  };

  const startNewSession = () => {
    persistCurrentSession();
    const fresh = createNewSession(state.cwd, 'New session');
    state.session = fresh;
    state.sessions = [fresh, ...state.sessions.filter((s) => s.id !== fresh.id)];
    state.scrollOffset = 0;
    state.input = '';
    state.cursorPos = 0;
    showToast('Started a new chat');
  };

  const enterScreen = () => {
    process.stdout.write(`${SCREEN_ON}${state.mouseOn ? MOUSE_ON : ''}`);
    try { process.stdin.setRawMode(true); } catch {}
    process.stdin.resume();
    paintNow(true);
  };

  /** Hands the terminal back: to the shell on exit, or to an editor. Safe to call twice. */
  const leaveScreen = () => {
    try { process.stdin.setRawMode(false); } catch {}
    process.stdin.pause();
    process.stdout.write(SCREEN_OFF);
  };

  /** Ctrl+Z: back to the shell until `fg`. */
  const suspend = () => {
    leaveScreen();
    process.once('SIGCONT', enterScreen);
    process.kill(process.pid, 'SIGTSTP');
  };

  const openExternalEditor = () => {
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    const tmpDir = mkdtempSync(join(os.tmpdir(), 'skimpcode-edit-'));
    const tmpFile = join(tmpDir, 'prompt.md');
    writeFileSync(tmpFile, state.input, 'utf8');

    leaveScreen();

    const [cmd, ...args] = editor.split(/\s+/);
    const { error, status } = spawnSync(cmd, [...args, tmpFile], { stdio: 'inherit' });

    let nextText = state.input;
    try { nextText = readFileSync(tmpFile, 'utf8').replace(/\r\n?/g, '\n').trimEnd(); } catch {}
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}

    enterScreen();
    if (error || status) {
      showToast(error ? `Could not open ${cmd} (${error.code}). Set EDITOR to an editor you have` : `${cmd} ended with an error, so your message is as it was`, 8000);
      return;
    }
    setInput(nextText);
    if (nextText) showToast(`Got your message back from ${cmd}. Press enter to send it`);
  };

  const copyText = async (text, what) => {
    if (!text?.trim()) {
      showToast('Nothing to copy');
      return;
    }
    showToast((await copyToClipboard(text)) ? `Copied ${what}` : 'Could not copy: no clipboard tool found');
  };

  /** Reads the changes into the review screen again, staying on the same file and line. */
  const loadChanges = async (view) => {
    const res = await collectReviewDiff(state.cwd, { staged: view.staged });
    if (state.view !== view) return;
    const path = view.files[view.file]?.path || view.path;
    view.loading = false;
    view.error = res.ok ? '' : `Could not read the changes: ${res.error}`;
    view.files = res.ok ? parseDiff(res.diff, { showSecrets: state.showSecrets }) : [];
    const at = view.files.findIndex((f) => f.path === path || f.path.startsWith(`${path.replace(/\/$/, '')}/`));
    if (path && at < 0 && res.ok && path === view.path) showToast(`${path} has not changed`);
    if (at !== view.file) view.line = 0;
    view.file = Math.max(0, at);
    view.path = '';
    const last = view.files[view.file] ? changeRows(view.files[view.file]).length - 1 : 0;
    view.line = Math.max(0, Math.min(view.line, last));
    view.anchor = view.line;
    for (const note of state.notes) {
      const file = view.files.find((f) => f.path === note.path);
      const row = file ? changeRows(file).findIndex((l) => l.type !== 'hunk' && (l.newNo ?? l.oldNo) === note.to) : -1;
      note.row = Math.max(0, row);
    }
    schedulePaint();
  };

  const openChanges = async (target = '') => {
    const staged = target === '--staged' || target === 'staged';
    const view = { kind: 'changes', staged, path: staged ? '' : target, files: [], file: 0, line: 0, anchor: 0, top: 0, notes: state.notes, undone: state.undone, draft: null, loading: true };
    state.view = view;
    schedulePaint();
    await loadChanges(view);
  };

  const openSession = (chosen) => {
    if (!chosen || chosen === state.session) return;
    if (state.busy) {
      showToast('Wait for the reply, or stop it first');
      return;
    }
    persistCurrentSession();
    state.session = chosen;
    state.scrollOffset = 0;
    showToast(`Opened: ${chatTitle(chosen)}`);
  };

  const setModel = ({ provider, model }) => {
    const chosen = resolveProviderChoice(provider, model);
    if (!chosen.ready) {
      showToast(setupHint(provider), 8000);
      return;
    }
    state.provider = chosen.provider;
    state.model = chosen.model;
    state.contextWindow = chosen.contextWindow;
    saveTuiConfig({ provider: chosen.provider, model: chosen.model });
    showToast(`Now using ${[PROVIDER_NAMES[chosen.provider], chosen.provider === 'auto' ? '' : chosen.model].filter(Boolean).join(' · ')}`);
  };

  const setMode = (mode) => {
    state.agentMode = mode.id;
    saveTuiConfig({ agentMode: mode.id });
    showToast(`${mode.label}: ${mode.shortDesc}`);
  };

  const stopTurn = () => {
    if (!state.busy || !activeAbort) return false;
    activeAbort.abort();
    showToast('Stopping…');
    return true;
  };

  /** Looks again for models, for someone who just installed or started one. */
  const recheckSetup = async () => {
    showToast('Checking…');
    await hydrateTuiState(state);
    const found = Object.keys(state.availability).filter((id) => id !== 'auto' && state.availability[id]).map((id) => PROVIDER_NAMES[id]);
    showToast(found.length ? `Ready: ${found.join(', ')}` : 'Nothing found yet. Finish the install, then check again', 5000);
  };

  const executeSlashCommand = async (rawCmd) => {
    const parts = rawCmd.trim().split(/\s+/);
    const typed = parts[0].toLowerCase();
    const cmd = SLASH_COMMANDS.find((c) => c.alias === typed)?.cmd || typed;
    const arg = parts.slice(1).join(' ');

    // These replace the messages that a running reply is still writing to.
    if (state.busy && ['/new', '/clear', '/undo', '/redo', '/compact'].includes(cmd)) {
      showToast('Wait for the reply, or stop it first');
      return;
    }

    // The rest is about the chat, or opens a screen of its own.
    if (state.view && !['/theme', '/motion', '/secrets', '/mouse', '/help', '/keys', '/quit', '/exit'].includes(cmd)) closeView();

    if (cmd === '/quit' || cmd === '/exit') {
      cleanupAndExit(0);
      return;
    }
    if (cmd === '/new' || cmd === '/clear') {
      startNewSession();
      return;
    }
    if (cmd === '/help' || cmd === '/keys') {
      openModal('palette');
      return;
    }
    if (cmd === '/theme') {
      if (arg && THEME_LIST.some((t) => t.id === arg)) {
        state.themeId = arg;
        state.previewThemeId = null;
        saveTuiConfig({ theme: arg });
        showToast(`Colors: ${THEME_LIST.find((t) => t.id === arg).name}`);
        paintNow(true);
      } else {
        openModal('themes');
      }
      return;
    }
    if (cmd === '/model') {
      const choice = arg ? parseModelFlag(undefined, arg) : null;
      if (choice?.provider) setModel(choice);
      else if (arg) showToast(`Which provider has ${arg}? Type it as provider/model, for example ollama/${arg}`, 6000);
      else openModal('models');
      return;
    }
    if (cmd === '/chats' || cmd === '/session') {
      openModal('sessions');
      return;
    }
    if (cmd === '/safety') {
      openModal('sandbox');
      return;
    }
    if (cmd === '/mode') {
      const mode = AGENT_MODES.find((m) => [m.id, m.label.toLowerCase()].includes(arg.toLowerCase()));
      if (mode) setMode(mode);
      else openModal('mode');
      return;
    }
    if (cmd === '/mouse') {
      state.mouseOn = !state.mouseOn;
      state.mouse = null;
      saveTuiConfig({ mouse: state.mouseOn });
      process.stdout.write(state.mouseOn ? MOUSE_ON : MOUSE_OFF);
      showToast(state.mouseOn ? 'Clicking is on' : 'Clicking is off, so you can select text. Type /mouse to turn it back on', 6000);
      return;
    }
    if (cmd === '/editor') {
      openExternalEditor();
      return;
    }
    if (cmd === '/thinking') {
      state.showThinking = !state.showThinking;
      saveTuiConfig({ showThinking: state.showThinking });
      state.flipped.thinking = new WeakSet();
      showToast(state.showThinking ? 'Showing the thinking' : 'Thinking hidden');
      paintNow(true);
      return;
    }
    if (cmd === '/route') {
      if (state.provider === 'auto') {
        openModal('models'); // turning routing off means choosing a model
      } else {
        setModel({ provider: 'auto' });
      }
      return;
    }
    if (cmd === '/copy') {
      const last = state.session.messages.findLast((m) => m.role === 'assistant' || m.role === 'shell');
      if (arg.toLowerCase() === 'code') await copyText(extractLastCodeBlock(last?.content), 'the code');
      else await copyText(last?.content, 'the last reply');
      return;
    }
    if (cmd === '/diff') {
      await openChanges(arg);
      return;
    }
    if (cmd === '/race') {
      await startRace(arg);
      return;
    }
    if (cmd === '/timeline') {
      openTimeline(state.session.messages.findLast((m) => m.role === 'assistant'));
      return;
    }
    if (cmd === '/motion') {
      state.motion = !state.motion;
      saveTuiConfig({ motion: state.motion });
      showToast(`Motion is ${state.motion ? 'on' : 'off'}`);
      return;
    }
    if (cmd === '/secrets') {
      state.showSecrets = !state.showSecrets;
      saveTuiConfig({ showSecrets: state.showSecrets });
      showToast(state.showSecrets ? 'API keys and passwords are readable on this screen now' : 'API keys and passwords show as dots');
      if (state.view?.kind === 'changes') await loadChanges(state.view);
      paintNow(true);
      return;
    }
    if (cmd === '/sidebar') {
      state.sidebarOpen = !state.sidebarOpen;
      saveTuiConfig({ sidebarOpen: state.sidebarOpen });
      if (state.sidebarOpen && (process.stdout.columns || 120) < 104) showToast('The side panel needs a wider window');
      paintNow(true);
      return;
    }
    if (cmd === '/details') {
      state.showDetails = !state.showDetails;
      saveTuiConfig({ showDetails: state.showDetails });
      state.flipped.tools = new WeakSet();
      showToast(state.showDetails ? 'Showing details' : 'Details hidden');
      paintNow(true);
      return;
    }
    if (cmd === '/review') {
      const review = await runInstantLocalReview(state.cwd);
      state.session.zeroTokenChecks = (state.session.zeroTokenChecks || 0) + 1;
      if (state.session.title === 'New session') state.session.title = 'Check my changes';
      pushSystemMarkdown(
        review.markdown,
        review.blockingCount > 0 ? 'error' : 'accent',
        review.filesCount ? [['Ask the model to look for bugs', `say:${encodeURIComponent(REVIEW_PROMPT)}`]] : [],
      );
      persistCurrentSession();
      return;
    }
    if (cmd === '/rules') {
      const rules = state.workspace.rules || [];
      const md = rules.length
        ? ['### Rules for this project', '', ...rules.map((r) => `- \`${r.file}\` (${r.alwaysApply ? 'always' : r.paths.join(', ') || 'scoped'})${r.description ? ` — ${r.description}` : ''}`)].join('\n')
        : 'This project has no rules. Add them as Markdown files in `.skimpcode/rules`, `.claude/rules` or `.cursor/rules`.';
      pushSystemMarkdown(md, 'info');
      return;
    }
    if (cmd === '/hooks') {
      const map = loadLifecycleHooks({ workspaceRoot: state.cwd });
      const lines = ['### Hooks that run here', ''];
      let total = 0;
      for (const ev of LIFECYCLE_HOOK_EVENTS) {
        const list = map.get(ev) || [];
        if (!list.length) continue;
        total += list.length;
        lines.push(`**${ev}**`);
        for (const h of list) lines.push(`- \`[${h.type}]\` ${h.matcher ? `matcher=\`${h.matcher}\` ` : ''}\`${h.command || h.url}\` _(${h.source})_`);
      }
      if (!total) lines.push('None. Hooks are commands you can run at points such as the start of a chat. Add them in `~/.skimpcode/hooks.json`.');
      const { count, problems, trusted } = inspectWorkspaceHooks(state.cwd);
      if (!trusted && count) lines.push('', `This project also has ${count} of its own, switched off. To see and allow them, run \`skimpcode hooks\`.`);
      for (const problem of problems) lines.push('', `Cannot use ${problem}`);
      pushSystemMarkdown(lines.join('\n'), 'info');
      return;
    }
    if (cmd === '/doctor') {
      await hydrateTuiState(state);
      const sb = state.workspace.sandbox;
      const ready = Object.entries(state.availability).filter(([k, ok]) => k !== 'auto' && ok).map(([k]) => PROVIDER_NAMES[k]);
      pushSystemMarkdown([
        '### Your setup',
        '',
        `- **Models**: ${ready.join(', ') || 'none yet'}`,
        `- **May change**: ${SAFETY[state.sandboxMode]?.label || state.sandboxMode}, internet for commands ${state.allowNetwork ? 'on' : 'off'}`,
        `- **Sandbox**: ${sb.available ? `on (${sb.backend})` : `not available. ${sb.reason}`}`,
        `- **Folder**: \`${state.cwd}\`${state.workspace.branch ? ` on \`${state.workspace.branch}\`` : ''}, ${state.workspace.modifiedFiles.length} changed files`,
        `- **Project rules**: ${state.workspace.rules.length}, **hooks**: ${state.workspace.hooksProblem || state.workspace.hooksCount}`,
        `- **Version**: ${state.version || 'unknown'}`,
        '',
        'Claude Code and Codex are listed when installed. This does not check that you are signed in.',
      ].join('\n'), 'accent');
      return;
    }
    if (cmd === '/undo') {
      if (state.session.messages.length === 0) {
        showToast('Nothing to undo');
        return;
      }
      const change = turnChanges.get(state.session.messages.at(-1));
      if (change && (undoAsked.change !== change || Date.now() - undoAsked.at > 15_000)) {
        undoAsked = { change, at: Date.now() };
        showToast(`Also puts back ${listFiles(change.files)}. /undo again to do it`, 15_000);
        return;
      }
      const popped = [];
      const last = state.session.messages.pop();
      if (last) popped.unshift(last);
      if (last?.role !== 'user' && state.session.messages.at(-1)?.role === 'user') {
        popped.unshift(state.session.messages.pop());
      }
      state.session.undoStack.push(popped);
      state.session.nativeSessionIds = {}; // the agent's own transcript still has what was removed
      persistCurrentSession();
      const res = await change?.undo();
      if (res?.ok === false) turnChanges.delete(last); // so /redo leaves the files alone too
      showToast(!change ? 'Removed. /redo puts it back' : res.ok ? `Put back ${listFiles(change.files)}. /redo repeats the change` : 'Only the message is gone. Its files changed again since, see /diff', 8000);
      refreshChanges();
      return;
    }
    if (cmd === '/redo') {
      const restored = state.session.undoStack.pop();
      if (!restored?.length) {
        showToast('Nothing to redo');
        return;
      }
      state.session.messages.push(...restored);
      state.session.nativeSessionIds = {};
      persistCurrentSession();
      const change = turnChanges.get(restored.at(-1));
      const res = await change?.redo();
      if (res?.ok === false) turnChanges.delete(restored.at(-1));
      showToast(!change ? 'Put back' : res.ok ? `Changed ${listFiles(change.files)} again` : 'Only the message is back. Its files changed since, see /diff', 8000);
      refreshChanges();
      return;
    }
    if (cmd === '/compact') {
      if (state.session.messages.length <= 2) {
        showToast('This chat is already short');
        return;
      }
      const kept = state.session.messages.slice(-2);
      const dropped = state.session.messages.length - kept.length;
      state.session.messages = [
        { role: 'system', tone: 'accent', content: `Forgot **${dropped} older message${dropped === 1 ? '' : 's'}**. The model no longer sees them.`, time: nowTime() },
        ...kept,
      ];
      state.session.nativeSessionIds = {};
      persistCurrentSession();
      showToast('Older messages forgotten');
      return;
    }
    if (cmd === '/export') {
      const savedPath = exportSessionMarkdown(state.session, state.cwd);
      pushSystemMarkdown(`Saved this chat to \`${savedPath}\`.`, 'accent');
      return;
    }
    showToast(`There is no ${typed} command. Type / to see them all`);
  };

  /** Sends a message, `!command` or `/command`. `keepInput` leaves what is being typed alone, for text that came from elsewhere. */
  const submitPromptText = async (rawText, { keepInput = false } = {}) => {
    const text = String(rawText || '').trim();
    if (!text) return;

    if (!keepInput) {
      state.input = '';
      state.cursorPos = 0;
    }
    state.autocomplete = null;
    state.historyIdx = -1;
    state.historySearch = null;
    if (state.inputHistory[0] !== text) state.inputHistory.unshift(text);
    state.inputHistory = state.inputHistory.slice(0, 60);

    const custom = expandSlashCommand(text, state.commands);
    if (text.startsWith('/') && !custom) {
      await executeSlashCommand(text);
      schedulePaint();
      return;
    }
    if (state.busy) {
      state.queued.push(text);
      schedulePaint();
      return;
    }

    if (text.startsWith('!')) {
      const command = text.slice(1).trim();
      if (!command) return;
      if (state.session.title === 'New session') state.session.title = `! ${quickSessionTitle(command)}`;
      const shellMsg = {
        role: 'shell',
        command,
        content: '',
        streaming: true,
        sandboxMode: state.sandboxMode,
        backend: state.workspace?.sandbox?.backend || 'none',
        time: nowTime(),
      };
      state.session.messages.push(shellMsg);
      state.scrollOffset = 0;
      state.busy = true;
      state.busySince = Date.now();
      activeAbort = new AbortController();
      paintNow();

      const { signal } = activeAbort;
      const res = await runSandboxedInlineShell({
        cwd: state.cwd,
        command,
        sandboxMode: state.sandboxMode,
        allowNetwork: state.allowNetwork,
        signal,
        onDelta: (chunk) => {
          shellMsg.content += chunk;
          schedulePaint();
        },
      });
      shellMsg.streaming = false;
      shellMsg.ok = res.ok;
      shellMsg.code = res.code;
      shellMsg.content = res.output;
      shellMsg.backend = res.backend;
      state.finished = { msg: shellMsg, at: animate(FINISH_MS) };
      state.session.zeroTokenChecks = (state.session.zeroTokenChecks || 0) + 1;
      state.busy = false;
      activeAbort = null;
      void inspectWorkspaceStatus(state.cwd).then((ws) => {
        state.workspace = ws;
        schedulePaint();
      });
      persistCurrentSession();
      finishTurn(signal.aborted);
      return;
    }

    const prompt = custom || text;
    const mentioned = extractMentionedFiles(prompt, state.cwd);
    const dirtyPaths = (state.workspace?.modifiedFiles || []).slice(0, 6).map((f) => f.path);
    const touchedFiles = [...new Set([...mentioned, ...dirtyPaths])];

    if (state.session.title === 'New session') state.session.title = quickSessionTitle(text);
    state.session.undoStack = [];
    state.session.nativeSessionIds = state.session.nativeSessionIds || {};
    const priorHistory = [...state.session.messages];

    state.session.messages.push({
      role: 'user',
      content: prompt,
      ...(custom ? { label: text } : {}),
      agentMode: state.agentMode,
      files: mentioned,
      time: nowTime(),
    });

    persistCurrentSession(); // so a crash or a closed window does not lose the message
    const assistantMsg = newReply(state.provider, state.model);
    state.session.messages.push(assistantMsg);
    state.scrollOffset = 0;
    startWork();

    const before = await snapshots.take();
    const res = await streamReply(assistantMsg, state.activity, {
      prompt,
      agentModeId: state.agentMode,
      sandboxMode: state.sandboxMode,
      touchedFiles,
      history: priorHistory,
      sessionId: state.session.id,
      nativeSessions: state.session,
    });
    if (!running) return; // closed meanwhile, and saved on the way out
    const change = await snapshots.since(before);
    if (change) turnChanges.set(assistantMsg, change);
    rememberNativeSession(state.session, res);
    countTokens(res);
    endWork();
    persistCurrentSession();
    finishTurn(res.cancelled);
  };

  const newReply = (provider, model) => ({
    role: 'assistant',
    provider,
    model,
    content: '',
    thinking: '',
    tools: [],
    streaming: true,
    startedAt: Date.now(),
    matchedRules: [],
    hookContextCount: 0,
  });

  const startWork = () => {
    state.busy = true;
    state.busySince = Date.now();
    state.activity = [0];
    activeAbort = new AbortController();
    if (SHOWS_PROGRESS) process.stdout.write('\x1b]9;4;3\x07');
    paintNow();
  };

  const refreshChanges = () => {
    void inspectWorkspaceStatus(state.cwd).then((ws) => {
      state.workspace = ws;
      schedulePaint();
    });
  };

  const endWork = () => {
    state.busy = false;
    state.working = null;
    activeAbort = null;
    if (SHOWS_PROGRESS) process.stdout.write('\x1b]9;4;0\x07');
    refreshChanges();
  };

  /** What each reply did to the files, for /undo. Only while the app is open: later, the files have moved on. */
  const snapshots = openSnapshots(state.cwd);
  const turnChanges = new WeakMap();
  let undoAsked = {};
  const listFiles = (files) => (files.length > 2 ? `${files[0]} and ${files.length - 1} more files` : files.join(' and '));

  const countTokens = (res) => {
    state.session.tokensUsed = (state.session.tokensUsed || 0) + (res.inputTokens || 0) + (res.outputTokens || 0);
    state.session.cachedTokens = (state.session.cachedTokens || 0) + (res.cachedTokens || 0);
  };

  /** Moves the glow on the map to the folder that a step is about, if it names one. */
  const workIn = (target) => {
    const place = placeOf(String(target || '').replaceAll(`${state.cwd}/`, ''), state.fileIndex);
    if (!place) return;
    state.working = place;
    state.heat[place.folder] ??= canMove(state) ? 0.3 : 1;
  };

  /** Runs one turn and writes everything it sends into `msg` as it comes. `activity` counts how much arrives. */
  const streamReply = async (msg, activity, turn) => {
    const arrived = (n) => {
      activity[Math.max(0, activity.length - 1)] = (activity.at(-1) || 0) + n;
      schedulePaint();
    };
    const res = await runStreamingTurn({
      cwd: state.cwd,
      provider: msg.provider,
      model: msg.model,
      carryOn: Boolean(opts['carry-on']),
      allowNetwork: state.allowNetwork,
      signal: activeAbort.signal,
      ...turn,
      onMeta: (meta) => {
        msg.provider = meta.effectiveProvider || msg.provider;
        msg.model = meta.effectiveModel;
        msg.routeReason = meta.routeReason || '';
        msg.resumedNative = Boolean(meta.resumedNative);
        msg.matchedRules = meta.matchedRules || [];
        msg.hookContextCount = meta.hookContextCount || 0;
        schedulePaint();
      },
      onTool: (tool) => {
        const idx = msg.tools.findIndex((t) => t.id === tool.id);
        const known = msg.tools[idx];
        const next = { startedAt: Date.now(), ...known, ...tool };
        if (next.done && !next.endedAt) next.endedAt = Date.now();
        if (known) msg.tools[idx] = next;
        else msg.tools.push(next);
        if (!next.done || !known) workIn(next.target);
        arrived(60);
        if (next.done && state.view?.kind === 'changes' && state.view.draft === null) run(loadChanges(state.view)); // watch them come in
      },
      onNotice: (text) => showToast(text, 8000),
      onAsk: askStep,
      onThinking: (chunk, isDelta) => {
        msg.thinking = isDelta ? `${msg.thinking}${chunk}` : chunk;
        arrived(chunk.length);
      },
      onDelta: (delta) => {
        msg.content += delta;
        arrived(delta.length);
      },
    });
    if (!running) return res;
    msg.streaming = false;
    msg.content = [res.text || msg.content, res.error].filter((part) => part?.trim()).join('\n\n') || '(no output)';
    msg.error = !res.ok && !res.cancelled;
    msg.elapsedMs = res.elapsedMs;
    msg.sandboxBackend = res.sandboxBackend;
    msg.matchedRules = res.matchedRules || msg.matchedRules;
    msg.tokensOut = res.outputTokens || 0;
    msg.inputTokens = res.inputTokens || 0;
    msg.cachedTokens = res.cachedTokens || 0;
    msg.tokPerSec = res.tokPerSec || 0;
    state.finished = { msg, at: animate(FINISH_MS) };
    return res;
  };

  /* ---------------- Race ---------------- */

  const startRace = async (question) => {
    if (!question) {
      state.view = state.lastRace;
      if (!state.view) setInput('/race ');
      showToast(state.view ? 'Your last race' : 'Type your question after /race');
      return;
    }
    if (state.busy) {
      showToast('Wait for the reply, or stop it first');
      return;
    }
    const racers = pickRacers(state, { limited: new Set(PROVIDER_IDS.filter((id) => id !== 'auto' && providerLimit(id))) });
    if (racers.length < 2) {
      showToast('A race needs two agents that are ready. /doctor shows which ones you have', 8000);
      return;
    }
    const lanes = racers.map(({ provider, model }) => ({ place: 0, top: null, activity: [0], msg: newReply(provider, model) }));
    state.view = { kind: 'race', question, lanes, focus: 0 };
    state.lastRace = state.view;
    startWork();
    const { signal } = activeAbort;
    const mentioned = extractMentionedFiles(question, state.cwd);
    let finished = 0;
    // They work in one folder at the same time, so none of them may write.
    const readOnly = AGENT_MODES.find((m) => m.id === state.agentMode)?.defaultSandbox === 'read-only';
    await Promise.all(lanes.map(async (lane, i) => {
      lane.res = await streamReply(lane.msg, lane.activity, {
        prompt: question,
        agentModeId: readOnly ? state.agentMode : 'plan',
        sandboxMode: 'read-only',
        touchedFiles: mentioned,
        history: state.session.messages,
        sessionId: `${state.session.id}-race-${i}`,
        nativeSessions: {},
      });
      if (lane.res.ok) lane.place = finished += 1;
      lane.finishedAt = animate(FINISH_MS);
      countTokens(lane.res);
      schedulePaint();
    }));
    if (!running) return;
    endWork();
    finishTurn(signal.aborted);
  };

  /** Puts one agent's answer in the chat and carries on with that agent. */
  const useAnswer = (index) => {
    const { question, lanes } = state.view;
    const lane = lanes[index];
    if (!lane) return;
    if (!lane.place) {
      showToast(lane.msg.streaming ? 'This one is still working' : 'This one has no answer to use');
      return;
    }
    if (state.busy) activeAbort.abort(); // the others can stop
    if (state.session.title === 'New session') state.session.title = quickSessionTitle(question);
    state.session.messages.push(
      { role: 'user', content: question, agentMode: 'plan', files: extractMentionedFiles(question, state.cwd), time: nowTime() },
      lane.msg,
    );
    state.session.undoStack = [];
    state.session.nativeSessionIds = {}; // no other conversation knows this answer
    rememberNativeSession(state.session, lane.res);
    state.view = null;
    state.lastRace = null;
    state.scrollOffset = 0;
    setModel({ provider: lane.msg.provider, model: lane.msg.model });
    persistCurrentSession();
  };

  const openTimeline = (msg) => {
    if (msg) state.view = { kind: 'timeline', msg, top: 0, openedAt: animate(TIMELINE_MS) };
    else showToast('No reply yet, so there is no timeline');
    schedulePaint();
  };

  /** Sends the next waiting message. After a stop they go back in the box instead, to edit or drop. */
  const finishTurn = (stopped) => {
    if (stopped && state.queued.length) setInput([...state.queued.splice(0), state.input].filter(Boolean).join('\n'));
    if (!stopped && !state.focused && Date.now() - state.busySince >= NOTICE_MS) {
      process.stdout.write(`\x07${SHOWS_NOTICES ? `\x1b]9;${chatTitle(state.session)}: done\x07` : ''}`);
    }
    if (state.view?.kind === 'changes' && state.view.draft === null) run(loadChanges(state.view));
    paintNow();
    if (state.queued.length && running) run(submitPromptText(state.queued.shift(), { keepInput: true }));
  };

  const applyAutocomplete = () => {
    const ac = state.autocomplete;
    if (!ac || !ac.items?.length) return false;
    const item = ac.items[ac.index];
    if (ac.kind === 'slash') {
      state.input = item.cmd;
      state.cursorPos = state.input.length;
      state.autocomplete = null;
      return true;
    }
    if (ac.kind === 'file') {
      const before = state.input.slice(0, ac.tokenStart);
      const after = state.input.slice(state.cursorPos);
      const inserted = `@${item} `;
      state.input = `${before}${inserted}${after}`;
      state.cursorPos = before.length + inserted.length;
      state.autocomplete = null;
      return true;
    }
    return false;
  };

  /** Enter or a click on a suggestion: runs a command, or adds the file to the message. */
  const pickSuggestion = async () => {
    const { kind } = state.autocomplete;
    applyAutocomplete();
    if (kind === 'slash') await submitPromptText(state.input);
    else setInput(state.input, state.cursorPos);
  };

  const updateHistorySearch = () => {
    const hs = state.historySearch;
    if (!hs) return;
    const q = hs.query.toLowerCase();
    const matches = state.inputHistory.filter((item) => item.toLowerCase().includes(q));
    hs.matches = matches;
    hs.index = matches.length ? Math.min(hs.index, matches.length - 1) : 0;
    hs.match = matches[hs.index] || '';
  };

  /** Runs row `index` of the open menu, for Enter and for a click. */
  const chooseRow = async (index) => {
    const { kind, items } = state.modal;
    if (kind === 'ask') return;
    const chosen = (kind === 'themes' ? THEME_LIST : items)[index];
    closeModal(!chosen);
    if (!chosen) return;
    if (kind === 'palette') await submitPromptText(chosen.cmd, { keepInput: true });
    else if (kind === 'themes') await executeSlashCommand(`/theme ${chosen.id}`);
    else if (kind === 'models') setModel(chosen);
    else if (kind === 'sessions') openSession(chosen);
    else if (kind === 'mode') setMode(chosen);
    else if (chosen.id === 'toggle-net') {
      state.allowNetwork = !state.allowNetwork;
      saveTuiConfig({ allowNetwork: state.allowNetwork });
      showToast(`Internet for commands is ${state.allowNetwork ? 'on' : 'off'}`);
    } else {
      state.sandboxMode = chosen.id;
      saveTuiConfig({ sandboxMode: chosen.id });
      showToast(`${chosen.label}: ${chosen.desc}`);
    }
  };

  const moveInModal = (step) => {
    const { modal } = state;
    const count = (modal.kind === 'themes' ? THEME_LIST : modal.items).length;
    if (count) modal.index = (modal.index + step + count) % count;
    if (modal.kind === 'themes') state.previewThemeId = THEME_LIST[modal.index].id;
    paintNow(modal.kind === 'themes');
  };

  const handleModalEvent = async (ev) => {
    const modal = state.modal;
    if (!modal) return;
    if (modal.kind === 'ask') {
      if (ev.type === 'key' && (ev.name === 'up' || ev.name === 'down')) return moveInModal(ev.name === 'up' ? -1 : 1);
      if (ev.type === 'key' && ev.name === 'escape') return answerStep(modal, 'deny');
      const answer = ev.type === 'char' && { y: 'allow', n: 'deny' }[ev.text.toLowerCase()];
      // Someone who was typing a message when the question came up has not answered it.
      if (answer && Date.now() - quietSince >= QUIET_MS) return answerStep(modal, answer);
      quietSince = Date.now();
      return;
    }
    if (ev.type === 'key' && ev.name === 'escape') {
      closeModal(true);
      return;
    }
    if (ev.type === 'key' && (ev.name === 'up' || ev.name === 'down')) {
      moveInModal(ev.name === 'up' ? -1 : 1);
      return;
    }
    if (ev.type === 'key' && ev.name === 'enter') {
      await chooseRow(modal.index);
      return;
    }

    if (modal.kind === 'palette') {
      if (ev.type === 'key' && ev.name === 'backspace') modal.query = modal.query.slice(0, -1);
      else if (ev.type === 'char') modal.query += ev.text;
      else return;
      modal.items = fuzzyFilter(state.commands, modal.query, (c) => `${c.cmd} ${c.desc}`, 25);
      modal.index = 0;
      paintNow();
      return;
    }

    if (modal.kind === 'sessions' && ev.type === 'char' && ev.text.toLowerCase() === 'n') {
      closeModal(false);
      await executeSlashCommand('/new');
    }
  };

  /* ---------------- Review Screen, Race and Timeline Keys ---------------- */

  const closeView = () => {
    state.view = null;
    paintNow(true);
  };

  const selectLine = (view, line, extend = false) => {
    const count = changeRows(view.files[view.file]).length;
    view.line = Math.max(0, Math.min(count - 1, line));
    if (!extend) view.anchor = view.line;
    view.follow = true;
  };

  const selectFile = (view, index) => {
    view.file = (index + view.files.length) % view.files.length;
    view.top = 0;
    selectLine(view, 0);
  };

  const keepNote = (view) => {
    const text = view.draft.trim();
    view.draft = null;
    if (!text) return;
    const file = view.files[view.file];
    const [first, last] = [Math.min(view.line, view.anchor), Math.max(view.line, view.anchor)];
    const picked = changeRows(file).slice(first, last + 1).filter((l) => l.type !== 'hunk');
    const numbers = picked.map((l) => l.newNo ?? l.oldNo);
    state.notes.push({
      path: file.path,
      row: last,
      from: numbers.length ? Math.min(...numbers) : 0,
      to: numbers.length ? Math.max(...numbers) : 0,
      code: picked.map((l) => `${{ add: '+', del: '-', ctx: ' ' }[l.type]}${l.text}`).join('\n'),
      text,
    });
    view.line = last;
    view.anchor = last;
  };

  const sendNotes = async () => {
    if (!state.notes.length) return;
    const prompt = reviewNotesPrompt(state.notes.splice(0));
    closeView();
    await submitPromptText(prompt, { keepInput: true });
  };

  /**
   * Takes lines back on disk: the ones pointed at, or all of change `whole`. The first call asks and shows which lines
   * would go. `putBack` reverses it.
   */
  const undoChange = async (view, whole) => {
    const file = view.files[view.file];
    const at = whole === undefined ? view.line : changeRows(file).findIndex((row) => row.type === 'hunk' && row.hunk === whole);
    const lines = pickedLines(file, at, whole === undefined ? view.anchor : at);
    if (!lines) {
      showToast('Point at a changed line, or at the heading for all of it');
      return;
    }
    const { hunk, picked, first, last } = lines;
    const patch = changePatch(file, hunk, picked);
    const key = whole === undefined ? `lines:${first}:${last}` : `all:${whole}`;
    const asked = view.undoAsked === key;
    view.undoAsked = undefined;
    if (state.busy) showToast('Wait for the reply, or stop it first');
    else if (view.staged) showToast('These are staged. Open /diff to undo parts of a file');
    else if (!patch) showToast('This file is new, so there is nothing to go back to', 5000);
    else if (!asked) {
      Object.assign(view, { undoAsked: key, undoFrom: first, undoTo: last });
      showToast(`${whole === undefined ? 'Press x' : 'Click'} again to put the old lines back in ${file.path}`, 5000);
    } else {
      const res = await applyChange(state.cwd, patch, { undo: true });
      if (res.ok) state.undone.push(patch);
      showToast(res.ok ? 'Undone in your file. Press u to put it back' : `Could not undo it: ${res.error}`, 6000);
      await loadChanges(view);
    }
  };

  const putBack = async (view) => {
    const patch = state.undone.at(-1);
    if (!patch) return;
    const res = await applyChange(state.cwd, patch);
    if (res.ok) state.undone.pop();
    showToast(res.ok ? 'Put back' : `Could not put it back: ${res.error}`, 6000);
    await loadChanges(view);
  };

  const handleChangesEvent = async (view, ev) => {
    if (view.draft !== null) {
      if (ev.type === 'char' || ev.type === 'paste') view.draft += ev.text.replace(/\r\n?/g, '\n');
      else if (ev.name === 'newline') view.draft += '\n';
      else if (ev.name === 'backspace') view.draft = view.draft.slice(0, before(view.draft, view.draft.length));
      else if (ev.name === 'enter') keepNote(view);
      else if (ev.name === 'escape') view.draft = null;
      return;
    }
    const key = ev.type === 'char' ? ev.text : ev.name;
    if (key === 'escape' || key === 'q') return closeView();
    if (key !== 'x') view.undoAsked = undefined;
    // These two also work once the last change is undone and the list is empty.
    if (key === 'u') return putBack(view);
    if (key === 'enter') return sendNotes();
    if (!view.files.length) return;
    if (key === 'up' || key === 'k') selectLine(view, view.line - 1, ev.shift);
    else if (key === 'down' || key === 'j') selectLine(view, view.line + 1, ev.shift);
    else if (key === 'pageup' || key === 'ctrl+u') selectLine(view, view.line - view.page);
    else if (key === 'pagedown' || key === 'ctrl+d') selectLine(view, view.line + view.page);
    else if (key === 'home') selectLine(view, 0);
    else if (key === 'end') selectLine(view, Infinity);
    else if (key === 'left' || key === 'right' || key === 'tab') selectFile(view, view.file + (key === 'left' ? -1 : 1));
    else if (key === 'n') {
      const next = changeRows(view.files[view.file]).findIndex((l, i) => i > view.line && l.type === 'hunk');
      if (next < 0) selectFile(view, view.file + 1);
      else selectLine(view, next);
    } else if (key === 'c') view.draft = '';
    else if (key === 'x') await undoChange(view);
  };

  const handleViewEvent = async (ev) => {
    const { view } = state;
    const key = ev.type === 'char' ? ev.text : ev.name;
    if (view.kind === 'changes') await handleChangesEvent(view, ev);
    else if (key === 'escape' || key === 'q') {
      if (view.kind !== 'race' || !stopTurn()) closeView();
    } else if (view.kind === 'race') {
      const lane = view.lanes[view.focus];
      if (key === 'left' || key === 'right' || key === 'tab') view.focus = (view.focus + (key === 'left' ? -1 : 1) + view.lanes.length) % view.lanes.length;
      else if (/^[1-9]$/.test(key)) useAnswer(Number(key) - 1);
      else if (key === 'enter') useAnswer(view.focus);
      else scrollView({ up: -2, down: 2, pageup: -10, pagedown: 10 }[key] || 0, lane);
    } else scrollView({ up: -1, down: 1, pageup: -10, pagedown: 10 }[key] || 0);
    schedulePaint();
  };

  const scrollView = (rows, lane = state.view.lanes?.[state.view.focus]) => {
    const { view } = state;
    if (!rows) return;
    if (lane) lane.top = Math.max(0, Math.min(lane.max || 0, (lane.top ?? (lane.msg.streaming ? lane.max : 0)) + rows));
    else {
      view.top = Math.max(0, view.top + rows); // drawing stops it at the end
      view.follow = false;
    }
  };

  const setHover = (index, list) => {
    if (!list || list.index === index) return false;
    list.index = index;
    if (list.kind === 'themes') state.previewThemeId = THEME_LIST[index].id;
    return true;
  };

  /** Runs what was drawn under the pointer. render.mjs names these actions. */
  const runAction = async (zone, x) => {
    const [name, ...args] = zone.action.split(':');
    const rest = args.join(':');
    const message = args[0]?.startsWith('lane') ? state.view?.lanes?.[Number(args[0].slice(4))]?.msg : state.session.messages[Number(args[0])];
    if (name === 'cmd') await executeSlashCommand(rest);
    else if (name === 'say') await submitPromptText(decodeURIComponent(rest), { keepInput: true });
    else if (name === 'fill') setInput(decodeURIComponent(rest));
    else if (name === 'folder') {
      const mention = `@${decodeURIComponent(rest)} `;
      setInput(`${state.input.slice(0, state.cursorPos)}${mention}${state.input.slice(state.cursorPos)}`, state.cursorPos + mention.length);
    } else if (name === 'timeline') openTimeline(message);
    else if (name === 'vkey') await handleViewEvent(rest.length === 1 ? { type: 'char', text: rest } : { type: 'key', name: rest });
    else if (name === 'vfile') selectFile(state.view, Number(rest));
    else if (name === 'vline') {
      const line = Number(rest);
      if (state.view.draft !== null) keepNote(state.view);
      else if (state.view.line === line && state.view.anchor === line && line > 0) state.view.draft = '';
      selectLine(state.view, line);
    } else if (name === 'vgo') {
      if (state.view.draft !== null) keepNote(state.view);
      selectLine(state.view, Number(rest));
    } else if (name === 'vundo') await undoChange(state.view, Number(rest));
    else if (name === 'vnote') state.notes.splice(Number(rest), 1);
    else if (name === 'lane') state.view.focus = Number(rest);
    else if (name === 'use') useAnswer(Number(rest));
    else if (name === 'send') await submitPromptText(state.input);
    else if (name === 'stop') stopTurn();
    else if (name === 'close') state.modal?.kind === 'ask' ? answerStep(state.modal, 'deny') : closeModal(true);
    else if (name === 'answer') answerStep(state.modal, rest);
    else if (name === 'row') await chooseRow(Number(rest));
    else if (name === 'key') await handleLeaderChord({ type: 'char', text: rest });
    else if (name === 'session') openSession(state.sessions.find((s) => s.id === rest));
    else if (name === 'file') await openChanges(decodeURIComponent(rest));
    else if (name === 'copy') await copyText(message?.content, 'the message');
    else if (name === 'code') await copyText(codeBlocks(message?.content)[Number(args[1])], 'the code');
    else if (name === 'check') await recheckSetup();
    else if (name === 'bottom') state.scrollOffset = 0;
    else if (name === 'unqueue') setInput([state.queued.splice(Number(rest), 1)[0], state.input].filter(Boolean).join('\n'));
    else if (name === 'think' || name === 'tools') {
      const flipped = state.flipped[name === 'think' ? 'thinking' : 'tools'];
      if (!flipped.delete(message)) flipped.add(message);
      keepPlace = true;
    } else if (name === 'cursor') {
      setInput(state.input, offsetAtColumn(state.input, Number(args[0]), Number(args[1]), x - zone.from));
    } else if (name === 'pick') {
      state.autocomplete.index = Number(rest);
      await pickSuggestion();
    } else if (name === 'setup') {
      const choice = SETUP_CHOICES.find((c) => c.id === rest);
      const copied = await copyToClipboard(choice.copy);
      showToast(`${copied ? 'Copied' : 'Run'}: ${choice.copy}  Then ${choice.then}`, 12_000);
    } else if (name === 'retry') {
      if (state.busy) return;
      const at = state.session.messages.findLastIndex((m) => m.role === 'user');
      const [asked] = state.session.messages.splice(at);
      await submitPromptText(asked.label || asked.content, { keepInput: true });
    }
    schedulePaint();
  };

  const zoneAt = ({ x, y }) => zones.find((z) => z.row === y && x >= z.from && x <= z.to);

  const handleMouse = async (ev) => {
    const zone = zoneAt(ev);
    if (ev.type === 'click') {
      if (zone) await runAction(zone, ev.x);
      else if (state.modal && state.modal.kind !== 'ask') closeModal(true);
      return;
    }
    if (ev.type === 'drag' && state.view?.kind === 'changes' && !state.modal) {
      if (zone?.action.startsWith('vline:') && state.view.draft === null) {
        selectLine(state.view, Number(zone.action.slice(6)), true);
        schedulePaint();
      }
      return;
    }
    if (ev.type === 'drag') {
      if (Date.now() - lastSelectHint > 60_000) {
        lastSelectHint = Date.now();
        showToast(`To select text, hold ${SELECT_KEY} while dragging, or type /mouse`, 6000);
      }
      return;
    }
    const was = state.mouse && zoneAt(state.mouse);
    state.mouse = { x: ev.x, y: ev.y };
    const [name, index] = zone?.action.split(':') || [];
    const moved = name === 'row' ? setHover(Number(index), state.modal) : name === 'pick' ? setHover(Number(index), state.autocomplete) : false;
    if (moved || was !== zone) schedulePaint();
  };

  const handleLeaderChord = async (ev) => {
    state.leaderActive = false;
    if (leaderTimer) clearTimeout(leaderTimer);
    if (ev.type === 'key' && ev.name === 'escape') {
      paintNow();
      return;
    }
    const ch = ev.type === 'char' ? ev.text.toLowerCase() : '';
    if (CTRL_X_KEYS[ch]) await executeSlashCommand(CTRL_X_KEYS[ch]);
    paintNow();
  };

  const handleEvent = async (ev) => {
    if (ev.type === 'focus') {
      state.focused = ev.on;
      return;
    }
    if (ev.type === 'click' || ev.type === 'move' || ev.type === 'drag') {
      await handleMouse(ev);
      return;
    }
    if (ev.type === 'wheel' && state.modal) {
      moveInModal(ev.delta > 0 ? -1 : 1);
      return;
    }
    if (ev.type === 'wheel' && state.view) {
      scrollView(-ev.delta);
      schedulePaint();
      return;
    }
    if (ev.type === 'wheel') {
      state.scrollOffset = Math.max(0, state.scrollOffset + ev.delta);
      schedulePaint();
      return;
    }

    if (ev.type === 'key' && ev.name === 'ctrl+c') {
      if (stopTurn()) return;
      if (state.modal) {
        closeModal(true);
        return;
      }
      if (state.view) {
        closeView();
        return;
      }
      if (state.historySearch) {
        state.historySearch = null;
        paintNow();
        return;
      }
      if (state.input) {
        setInput('');
        return;
      }
      const now = Date.now();
      if (now - lastCtrlC < 1500) {
        cleanupAndExit(0);
        return;
      }
      lastCtrlC = now;
      showToast('Press Ctrl+C again to close SkimpCode');
      return;
    }

    if (state.modal) {
      await handleModalEvent(ev);
      return;
    }

    if (state.leaderActive) {
      await handleLeaderChord(ev);
      return;
    }

    if (state.view) {
      await handleViewEvent(ev);
      return;
    }

    // Reverse History Search (`Ctrl+R`)
    if (state.historySearch) {
      if (ev.type === 'key' && ev.name === 'escape') {
        state.historySearch = null;
        paintNow();
        return;
      }
      if (ev.type === 'key' && ev.name === 'ctrl+r') {
        const len = state.historySearch.matches?.length || 0;
        if (len > 1) state.historySearch.index = (state.historySearch.index + 1) % len;
        updateHistorySearch();
        paintNow();
        return;
      }
      if (ev.type === 'key' && (ev.name === 'enter' || ev.name === 'tab')) {
        if (state.historySearch.match) {
          state.input = state.historySearch.match;
        }
        state.historySearch = null;
        setInput(state.input);
        return;
      }
      if (ev.type === 'key' && ev.name === 'backspace') {
        state.historySearch.query = state.historySearch.query.slice(0, -1);
        state.historySearch.index = 0;
        updateHistorySearch();
        paintNow();
        return;
      }
      if (ev.type === 'char') {
        state.historySearch.query += ev.text;
        state.historySearch.index = 0;
        updateHistorySearch();
        paintNow();
        return;
      }
      return;
    }

    if (ev.type === 'key') {
      if (ev.name === 'ctrl+x') {
        state.leaderActive = true;
        if (leaderTimer) clearTimeout(leaderTimer);
        leaderTimer = setTimeout(() => {
          state.leaderActive = false;
          schedulePaint();
        }, 3500);
        paintNow();
        return;
      }
      if (ev.name === 'ctrl+p') {
        openModal('palette');
        return;
      }
      if (ev.name === 'ctrl+t') {
        openModal('themes');
        return;
      }
      if (ev.name === 'ctrl+o') {
        await executeSlashCommand('/thinking');
        return;
      }
      if (ev.name === 'ctrl+r') {
        state.autocomplete = null;
        state.historySearch = { query: '', index: 0, matches: [...state.inputHistory], match: state.inputHistory[0] || '' };
        paintNow();
        return;
      }
      if (ev.name === 'ctrl+l') {
        paintNow(true);
        return;
      }
      if (ev.name === 'ctrl+z') {
        suspend();
        return;
      }
      if (ev.name === 'escape') {
        if (state.autocomplete) {
          state.autocomplete = null;
          paintNow();
        } else stopTurn();
        return;
      }
      if (ev.name === 'pageup' || ev.name === 'ctrl+u') {
        state.scrollOffset = Math.max(0, state.scrollOffset + 10);
        paintNow();
        return;
      }
      if (ev.name === 'pagedown' || ev.name === 'ctrl+d') {
        state.scrollOffset = Math.max(0, state.scrollOffset - 10);
        paintNow();
        return;
      }

      if (state.autocomplete) {
        if (ev.name === 'up') {
          const n = state.autocomplete.items.length;
          state.autocomplete.index = (state.autocomplete.index - 1 + n) % n;
          paintNow();
          return;
        }
        if (ev.name === 'down') {
          const n = state.autocomplete.items.length;
          state.autocomplete.index = (state.autocomplete.index + 1) % n;
          paintNow();
          return;
        }
        if (ev.name === 'tab') {
          applyAutocomplete();
          refreshAutocomplete();
          paintNow();
          return;
        }
        if (ev.name === 'enter') {
          await pickSuggestion();
          return;
        }
      }

      if (ev.name === 'tab' || ev.name === 'shift+tab') {
        const idx = AGENT_MODES.findIndex((m) => m.id === state.agentMode);
        const step = ev.name === 'shift+tab' ? -1 : 1;
        setMode(AGENT_MODES[(idx + step + AGENT_MODES.length) % AGENT_MODES.length]);
        return;
      }

      if (ev.name === 'enter') {
        await submitPromptText(state.input);
        return;
      }
      const { input, cursorPos } = state;
      if (ev.name === 'newline') {
        setInput(`${input.slice(0, cursorPos)}\n${input.slice(cursorPos)}`, cursorPos + 1);
        return;
      }
      if (ev.name === 'backspace') {
        const to = before(input, cursorPos);
        setInput(`${input.slice(0, to)}${input.slice(cursorPos)}`, to);
        return;
      }
      if (ev.name === 'delete') {
        setInput(`${input.slice(0, cursorPos)}${input.slice(after(input, cursorPos))}`, cursorPos);
        return;
      }
      if (ev.name === 'ctrl+k') {
        setInput(input.slice(0, cursorPos));
        return;
      }
      if (ev.name === 'ctrl+w' || ev.name === 'alt+backspace') {
        const left = input.slice(0, cursorPos).replace(/\S+\s*$/, '');
        setInput(`${left}${input.slice(cursorPos)}`, left.length);
        return;
      }
      if (ev.name === 'alt+b') {
        const left = state.input.slice(0, state.cursorPos).replace(/\S+\s*$/, '');
        state.cursorPos = left.length;
        paintNow();
        return;
      }
      if (ev.name === 'alt+f') {
        const right = state.input.slice(state.cursorPos);
        const m = right.match(/^\s*\S+/);
        if (m) state.cursorPos += m[0].length;
        paintNow();
        return;
      }
      if (ev.name === 'left') {
        state.cursorPos = before(input, cursorPos);
        paintNow();
        return;
      }
      if (ev.name === 'right') {
        state.cursorPos = after(input, cursorPos);
        paintNow();
        return;
      }
      if (ev.name === 'home' || ev.name === 'ctrl+a') {
        state.cursorPos = 0;
        paintNow();
        return;
      }
      if (ev.name === 'end' || ev.name === 'ctrl+e') {
        state.cursorPos = state.input.length;
        paintNow();
        return;
      }
      if ((ev.name === 'up' || ev.name === 'down') && state.historyIdx < 0) {
        const to = lineMove(input, cursorPos, ev.name === 'up' ? -1 : 1);
        if (to !== null) {
          state.cursorPos = to;
          paintNow();
          return;
        }
      }
      if (ev.name === 'up') {
        if ((!state.input || state.historyIdx >= 0) && state.inputHistory.length > 0) {
          state.historyIdx = Math.min(state.inputHistory.length - 1, state.historyIdx + 1);
          state.input = state.inputHistory[state.historyIdx];
          state.cursorPos = state.input.length;
          paintNow();
        } else if (state.session.messages.length > 0) {
          state.scrollOffset += 2;
          paintNow();
        }
        return;
      }
      if (ev.name === 'down') {
        if (state.historyIdx >= 0) {
          state.historyIdx -= 1;
          state.input = state.historyIdx >= 0 ? state.inputHistory[state.historyIdx] : '';
          state.cursorPos = state.input.length;
          paintNow();
        } else if (state.scrollOffset > 0) {
          state.scrollOffset = Math.max(0, state.scrollOffset - 2);
          paintNow();
        }
        return;
      }
    }

    if (ev.type === 'char' || ev.type === 'paste') {
      const chunk = ev.text.replace(/\r\n?/g, '\n');
      setInput(`${state.input.slice(0, state.cursorPos)}${chunk}${state.input.slice(state.cursorPos)}`, state.cursorPos + chunk.length);
    }
  };

  let resolveExit;
  const exitPromise = new Promise((r) => {
    resolveExit = r;
  });

  const dataProblems = [];
  const cleanupAndExit = (code = 0) => {
    if (!running) return;
    running = false;
    if (activeAbort) {
      try { activeAbort.abort(); } catch {}
    }
    if (paintTimer) clearTimeout(paintTimer);
    if (spinInterval) clearInterval(spinInterval);
    if (gitRefreshInterval) clearInterval(gitRefreshInterval);
    if (toastTimer) clearTimeout(toastTimer);
    if (leaderTimer) clearTimeout(leaderTimer);
    if (escTimer) clearTimeout(escTimer);
    for (const m of state.session.messages.filter((m) => m.streaming)) {
      m.streaming = false; // or it would still look busy when this chat is opened again
      m.content ||= 'Stopped.';
    }
    persistCurrentSession();

    process.stdin.off('data', onStdin);
    process.stdout.off('resize', onResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    process.off('uncaughtExceptionMonitor', leaveScreen);
    leaveScreen();
    snapshots.close();
    // Said again here, because a note on the screen goes away and these name files to keep.
    for (const problem of dataProblems) console.error(problem);
    resolveExit(code);
  };

  const onSignal = (_signal, number) => cleanupAndExit(128 + number);
  const onResize = () => paintNow(true);
  /** One failed command must not take the whole app, and the chat, down with it. */
  const run = (work) => work.catch((err) => showToast(`That did not work: ${err instanceof Error ? err.message : err}`, 8000));

  const decoder = new StringDecoder('utf8');
  let partial = '';
  let escTimer = null;
  // Events are not awaited, so typing and clicks still work while a reply is running.
  const feed = (text) => {
    for (const ev of parseInputChunk(text)) {
      if (!running) break;
      run(handleEvent(ev));
    }
  };
  const onStdin = (buf) => {
    lastInputAt = Date.now();
    if (escTimer) clearTimeout(escTimer);
    const [ready, rest] = splitIncomplete(partial + decoder.write(buf));
    partial = rest;
    feed(ready);
    // Nothing followed, so it was the Esc key itself. An open paste waits for its end.
    if (partial && !partial.startsWith('\x1b[200~')) {
      escTimer = setTimeout(() => {
        const key = partial;
        partial = '';
        feed(key);
      }, 50);
    }
  };

  // Over SSH every moving frame is sent across the network, so the map stands still there.
  if (process.env.SSH_CONNECTION || process.env.TERM === 'dumb') state.motion = false;
  if (state.motion) {
    state.clock = 0;
    state.rise = 0;
    if (process.platform === 'darwin') {
      execFile('defaults', ['read', 'com.apple.universalaccess', 'reduceMotion'], (err, out) => {
        if (err || out.trim() !== '1') return; // "Reduce motion" in System Settings
        state.motion = false;
        state.rise = 1;
      });
    }
  }

  // Paint the first frame right away.
  enterScreen();
  process.stdin.on('data', onStdin);
  process.stdout.on('resize', onResize);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal); // the window was closed
  // A crash must not leave the shell in raw mode, and its message must land on the normal screen.
  process.on('uncaughtExceptionMonitor', leaveScreen);

  if ((opts.session || opts.continue) && !state.session.messages.length) showToast('No saved session found, so this is a new one', 6000);
  onSavedDataProblem((problem) => {
    dataProblems.push(problem);
    showToast(problem, 12_000);
  });
  const repoHooks = inspectWorkspaceHooks(state.cwd);
  if (repoHooks.problems.length) showToast(`Cannot use this project's hooks: ${repoHooks.problems[0]}`, 8000);
  else if (!repoHooks.trusted) showToast(`This project has ${repoHooks.count} hook(s) of its own, switched off. See: skimpcode hooks`, 8000);

  // Load git status, the file index, rules and hooks after the first frame.
  run(hydrateTuiState(state).then(() => {
    schedulePaint();
    if (state.workspace.hooksProblem) showToast(`Nothing can be sent yet: ${state.workspace.hooksProblem}`, 12_000);
    if (opts.initialPrompt && running) {
      run(submitPromptText(opts.initialPrompt));
    }
  }));

  /** One moment of the start screen: the ground drifts, the hills come up, and one follows the mouse. */
  const moveMap = () => {
    const left = IDLE_MS - (Date.now() - lastInputAt);
    if (!canMove(state) || left <= 0) {
      if (state.rise >= 1 || !state.hydrated) return false;
      state.rise = 1; // nobody is watching the hills come up, so draw them where they end
      return true;
    }
    state.clock = (state.clock || 0) + TICK_MS * Math.min(1, left / 3000);
    if (state.hydrated) state.rise = Math.min(1, state.rise + (1.02 - state.rise) * 0.09);
    if (state.mouse) {
      state.pointer ??= { ...state.mouse, power: 0 };
      state.pointer.x += (state.mouse.x - state.pointer.x) * 0.25;
      state.pointer.y += (state.mouse.y - state.pointer.y) * 0.25;
      state.pointer.power += (1 - state.pointer.power) * 0.12;
    }
    return true;
  };

  /** The folder being worked in warms up, and the others cool down. */
  const moveHeat = () => {
    for (const [name, heat] of Object.entries(state.heat)) {
      const to = state.working?.folder === name ? 1 : 0;
      const next = canMove(state) ? heat + (to - heat) * (to ? 0.3 : 0.07) : to;
      if (next < 0.03) delete state.heat[name];
      else state.heat[name] = next;
    }
  };

  let ticks = 0;
  spinInterval = setInterval(() => {
    if (!running) return;
    ticks += 1;
    const warm = Object.keys(state.heat).length > 0;
    if (warm) moveHeat();
    if (state.busy) {
      if (canMove(state)) state.clock = (state.clock || 0) + TICK_MS;
      state.spinnerFrame = (state.spinnerFrame + 1) % 10;
      if (ticks % 3 === 0) {
        for (const activity of [state.activity, ...(state.view?.lanes || []).filter((l) => l.msg.streaming).map((l) => l.activity)]) {
          activity.push(0);
          if (activity === state.activity && activity.length > 600) activity.shift(); // a race draws all of it
        }
      }
      schedulePaint();
    } else if (warm || (!state.view && !state.modal && !state.session.messages.length && moveMap())) schedulePaint();
  }, TICK_MS);

  gitRefreshInterval = setInterval(() => {
    if (!state.busy && running) {
      void inspectWorkspaceStatus(state.cwd).then((ws) => {
        state.workspace = ws;
        schedulePaint();
      });
    }
  }, 12_000);

  return exitPromise;
}
