/**
 * 24-bit Truecolor theme catalog, agent modes, persistent TUI config, and ANSI text utilities.
 *
 * Designed for OpenCode-grade terminal aesthetics with SkimpCode's signature visual accents.
 */
import { readSaved, savedDataProblem, writeSaved } from '../../shared/saved-data.mjs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { join } from 'node:path';

export const TUI_CONFIG_PATH = join(os.homedir(), '.skimpcode', 'tui.json');
export const TUI_SESSIONS_PATH = join(os.homedir(), '.skimpcode', 'tui-sessions.json');

const DEFAULT_THEME = 'blueprint';

export const THEMES = Object.freeze({
  // The desktop app's Blueprint (src/workspace-product/v4/blueprint.css): cyan pencil on black paper, and orange only
  // for what is running or waiting for the person.
  blueprint: {
    id: 'blueprint',
    name: 'Blueprint',
    tagline: 'Cyan pencil and chalk on black drafting paper',
    bg: '#070909',
    bgElevated: '#0b1214',
    bgPanel: '#0d171a',
    bgHighlight: '#132930',
    bgInput: '#0a1113',
    border: '#1c3d47',
    borderActive: '#1bbfe3',
    text: '#dfe7e8',
    textMuted: '#93a8b0',
    textDim: '#647b84',
    primary: '#1bbfe3',
    secondary: '#8fe9fb',
    accent: '#7fdcae',
    warning: '#ff7a3c',
    error: '#ff7f86',
    diffAddBg: '#0c211a',
    diffAddFg: '#7fdcae',
    diffDelBg: '#29151a',
    diffDelFg: '#ff7f86',
    codeBg: '#050707',
    logoMuted: '#1bbfe3',
    logoBright: '#ecefee',
  },
  onyx: {
    id: 'onyx',
    name: 'Onyx',
    tagline: 'Black stone and bone white, almost no color',
    bg: '#0b0b0c',
    bgElevated: '#121214',
    bgPanel: '#171719',
    bgHighlight: '#26262a',
    bgInput: '#101012',
    border: '#2e2e33',
    borderActive: '#e6e1d6',
    text: '#e9e8e4',
    textMuted: '#a09f9c',
    textDim: '#737278',
    primary: '#e6e1d6',
    secondary: '#b5aea2',
    accent: '#93c9a4',
    warning: '#e0a458',
    error: '#e58a84',
    diffAddBg: '#13211a',
    diffAddFg: '#93c9a4',
    diffDelBg: '#2a1818',
    diffDelFg: '#e58a84',
    codeBg: '#080809',
    logoMuted: '#737278',
    logoBright: '#f4f2ec',
  },
  'skimp-obsidian': {
    id: 'skimp-obsidian',
    name: 'Skimp Obsidian',
    tagline: 'Deep obsidian canvas with electric cyan & emerald savings accents',
    bg: '#0c0e13',
    bgElevated: '#131722',
    bgPanel: '#171c28',
    bgHighlight: '#1f2738',
    bgInput: '#111520',
    border: '#252d3f',
    borderActive: '#38bdf8',
    text: '#e6edf7',
    textMuted: '#8894ab',
    textDim: '#566077',
    primary: '#38bdf8',
    secondary: '#a78bfa',
    accent: '#34d399',
    warning: '#fbbf24',
    error: '#f87171',
    diffAddBg: '#102922',
    diffAddFg: '#4ade80',
    diffDelBg: '#2e151a',
    diffDelFg: '#fb7185',
    codeBg: '#0a0c10',
    logoMuted: '#64748b',
    logoBright: '#f8fafc',
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    tagline: 'Iconic neutral graphite with terracotta & sky highlights',
    bg: '#101010',
    bgElevated: '#181818',
    bgPanel: '#1e1e1e',
    bgHighlight: '#282828',
    bgInput: '#161616',
    border: '#2c2c2c',
    borderActive: '#fab283',
    text: '#eeeeee',
    textMuted: '#8a8a8a',
    textDim: '#5c5c5c',
    primary: '#fab283',
    secondary: '#5c9cf5',
    accent: '#7fd88f',
    warning: '#f5a742',
    error: '#e06c75',
    diffAddBg: '#13261a',
    diffAddFg: '#7fd88f',
    diffDelBg: '#2b1619',
    diffDelFg: '#e06c75',
    codeBg: '#0c0c0c',
    logoMuted: '#787878',
    logoBright: '#ffffff',
  },
  tokyonight: {
    id: 'tokyonight',
    name: 'Tokyo Night',
    tagline: 'Midnight indigo with storm blue & neon violet',
    bg: '#1a1b26',
    bgElevated: '#1f2335',
    bgPanel: '#24283b',
    bgHighlight: '#2f3549',
    bgInput: '#16161e',
    border: '#3b4261',
    borderActive: '#7aa2f7',
    text: '#c0caf5',
    textMuted: '#787c99',
    textDim: '#565f89',
    primary: '#7aa2f7',
    secondary: '#bb9af7',
    accent: '#9ece6a',
    warning: '#e0af68',
    error: '#f7768e',
    diffAddBg: '#1b2b27',
    diffAddFg: '#9ece6a',
    diffDelBg: '#311e29',
    diffDelFg: '#f7768e',
    codeBg: '#15161e',
    logoMuted: '#565f89',
    logoBright: '#c0caf5',
  },
  catppuccin: {
    id: 'catppuccin',
    name: 'Catppuccin Mocha',
    tagline: 'Soothing pastel lavender, sapphire & mint on deep mocha',
    bg: '#1e1e2e',
    bgElevated: '#242537',
    bgPanel: '#2a2b3d',
    bgHighlight: '#36384e',
    bgInput: '#181825',
    border: '#45475a',
    borderActive: '#cba6f7',
    text: '#cdd6f4',
    textMuted: '#9399b2',
    textDim: '#6c7086',
    primary: '#cba6f7',
    secondary: '#89b4fa',
    accent: '#a6e3a1',
    warning: '#f9e2af',
    error: '#f38ba8',
    diffAddBg: '#1e3029',
    diffAddFg: '#a6e3a1',
    diffDelBg: '#34202b',
    diffDelFg: '#f38ba8',
    codeBg: '#151521',
    logoMuted: '#7f849c',
    logoBright: '#cdd6f4',
  },
  kanagawa: {
    id: 'kanagawa',
    name: 'Kanagawa',
    tagline: 'Sumi ink dark tones inspired by The Great Wave',
    bg: '#16161d',
    bgElevated: '#1f1f28',
    bgPanel: '#252535',
    bgHighlight: '#2f2f42',
    bgInput: '#1a1a22',
    border: '#363646',
    borderActive: '#7e9cd8',
    text: '#dcd7ba',
    textMuted: '#938aa9',
    textDim: '#727169',
    primary: '#7e9cd8',
    secondary: '#957fb8',
    accent: '#98bb6c',
    warning: '#e6c384',
    error: '#e82424',
    diffAddBg: '#1d2b1f',
    diffAddFg: '#98bb6c',
    diffDelBg: '#301a1e',
    diffDelFg: '#ff5d62',
    codeBg: '#121218',
    logoMuted: '#727169',
    logoBright: '#dcd7ba',
  },
  nord: {
    id: 'nord',
    name: 'Nord',
    tagline: 'Arctic polar night with frost blue & aurora green',
    bg: '#242933',
    bgElevated: '#2e3440',
    bgPanel: '#353c4a',
    bgHighlight: '#434c5e',
    bgInput: '#292e39',
    border: '#4c566a',
    borderActive: '#88c0d0',
    text: '#eceff4',
    textMuted: '#a3b1c6',
    textDim: '#6d7a92',
    primary: '#88c0d0',
    secondary: '#81a1c1',
    accent: '#a3be8c',
    warning: '#ebcb8b',
    error: '#bf616a',
    diffAddBg: '#27382e',
    diffAddFg: '#a3be8c',
    diffDelBg: '#3d282e',
    diffDelFg: '#d0747d',
    codeBg: '#1e222a',
    logoMuted: '#7b88a1',
    logoBright: '#eceff4',
  },
  gruvbox: {
    id: 'gruvbox',
    name: 'Gruvbox Dark',
    tagline: 'Warm retro charcoal with amber gold & bright aqua',
    bg: '#1d2021',
    bgElevated: '#282828',
    bgPanel: '#32302f',
    bgHighlight: '#3c3836',
    bgInput: '#222222',
    border: '#504945',
    borderActive: '#fe8019',
    text: '#ebdbb2',
    textMuted: '#a89984',
    textDim: '#7c6f64',
    primary: '#fe8019',
    secondary: '#83a598',
    accent: '#b8bb26',
    warning: '#fabd2f',
    error: '#fb4934',
    diffAddBg: '#262d1c',
    diffAddFg: '#b8bb26',
    diffDelBg: '#351d1a',
    diffDelFg: '#fb4934',
    codeBg: '#17191a',
    logoMuted: '#928374',
    logoBright: '#fbf1c7',
  },
  everforest: {
    id: 'everforest',
    name: 'Everforest',
    tagline: 'Calm mossy dark slate with sage green & soft amber',
    bg: '#232a2e',
    bgElevated: '#2b3339',
    bgPanel: '#323c41',
    bgHighlight: '#3c4841',
    bgInput: '#272e33',
    border: '#475258',
    borderActive: '#a7c080',
    text: '#d3c6aa',
    textMuted: '#9da9a0',
    textDim: '#7a8478',
    primary: '#a7c080',
    secondary: '#7fbbb3',
    accent: '#83c092',
    warning: '#dbbc7f',
    error: '#e67e80',
    diffAddBg: '#27382c',
    diffAddFg: '#a7c080',
    diffDelBg: '#3c2a2c',
    diffDelFg: '#e67e80',
    codeBg: '#1e2428',
    logoMuted: '#859289',
    logoBright: '#e6dec8',
  },
  ayu: {
    id: 'ayu',
    name: 'Ayu Mirage',
    tagline: 'Sleek maritime charcoal with warm tangerine & sky blue',
    bg: '#131721',
    bgElevated: '#1a202c',
    bgPanel: '#202736',
    bgHighlight: '#2a3346',
    bgInput: '#161b26',
    border: '#323d52',
    borderActive: '#ffcc66',
    text: '#cbccc6',
    textMuted: '#8a93a6',
    textDim: '#5c677d',
    primary: '#ffcc66',
    secondary: '#73d0ff',
    accent: '#bae67e',
    warning: '#ffa759',
    error: '#f28779',
    diffAddBg: '#1b2c20',
    diffAddFg: '#bae67e',
    diffDelBg: '#321d20',
    diffDelFg: '#f28779',
    codeBg: '#0f131b',
    logoMuted: '#707a8c',
    logoBright: '#f3f4f6',
  },
  matrix: {
    id: 'matrix',
    name: 'Matrix',
    tagline: 'High-contrast phosphor emerald on pitch black',
    bg: '#050806',
    bgElevated: '#0a120d',
    bgPanel: '#0e1a12',
    bgHighlight: '#15281c',
    bgInput: '#08100a',
    border: '#1c3b27',
    borderActive: '#22c55e',
    text: '#d1fae5',
    textMuted: '#6ee7b7',
    textDim: '#2f6f4e',
    primary: '#22c55e',
    secondary: '#4ade80',
    accent: '#86efac',
    warning: '#bef264',
    error: '#f87171',
    diffAddBg: '#0c2916',
    diffAddFg: '#4ade80',
    diffDelBg: '#2c1114',
    diffDelFg: '#f87171',
    codeBg: '#030604',
    logoMuted: '#166534',
    logoBright: '#4ade80',
  },
});

export const THEME_LIST = Object.values(THEMES);

export const AGENT_MODES = Object.freeze([
  {
    id: 'build',
    label: 'Build',
    shortDesc: 'Changes files and runs checks',
    colorKey: 'primary',
    defaultSandbox: 'workspace-write',
    systemHint: 'Mode: Build. Make minimal, verified code edits and run focused checks.',
  },
  {
    id: 'plan',
    label: 'Plan',
    shortDesc: 'Reads only, then proposes the steps',
    colorKey: 'secondary',
    defaultSandbox: 'read-only',
    systemHint: 'Mode: Plan (read-only). Analyze the codebase and propose a concise, step-by-step plan without modifying files.',
  },
  {
    id: 'review',
    label: 'Review',
    shortDesc: 'Reads only, and looks for bugs',
    colorKey: 'accent',
    defaultSandbox: 'read-only',
    systemHint: 'Mode: Review (read-only). Inspect diffs and files for concrete bugs, regressions, security issues, and missing edge cases.',
  },
  {
    id: 'fast',
    label: 'Quick',
    shortDesc: 'Short answers that use the fewest tokens',
    colorKey: 'warning',
    defaultSandbox: 'workspace-write',
    systemHint: 'Mode: Skimp (token-minimal). Answer concisely with exact file:line references and surgical patches only.',
  },
]);

/** What the agent may change. The ids are the `--sandbox` values. */
export const SAFETY = Object.freeze({
  'workspace-write': { label: 'This folder only', desc: 'Can edit this folder and temporary files, nothing else' },
  'read-only': { label: 'Read only', desc: 'Can read files but not change them' },
  off: { label: 'No limits', desc: 'Commands can change anything on this computer' },
});

export const PROVIDER_NAMES = Object.freeze({
  auto: 'Auto',
  codex: 'Codex',
  claude: 'Claude Code',
  agy: 'Antigravity',
  cerebras: 'Cerebras',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  grok: 'Grok',
  anthropic: 'Anthropic',
  ollama: 'Ollama',
});

export function getTheme(id) {
  return THEMES[id] || THEMES[DEFAULT_THEME];
}

export function loadTuiConfig(configPath = TUI_CONFIG_PATH) {
  const defaults = {
    theme: DEFAULT_THEME,
    sidebarOpen: true,
    showDetails: false,
    provider: 'auto',
    model: '',
    sandboxMode: 'workspace-write',
    allowNetwork: false,
    agentMode: 'build',
    mouse: true,
    motion: true,
    showSecrets: false,
  };
  const saved = readSaved(configPath, 'terminal settings') ?? {};
  // Obsidian was the default before Blueprint, and it was saved along with any other setting. It moves over once, as
  // in the desktop app. A theme chosen after that stays.
  const chosen = THEMES[saved.theme] && (saved.themeChosen || saved.theme !== 'skimp-obsidian');
  return { ...defaults, ...saved, theme: chosen ? saved.theme : defaults.theme };
}

export function saveTuiConfig(patch, configPath = TUI_CONFIG_PATH) {
  const next = { ...loadTuiConfig(configPath), themeChosen: true, ...patch };
  try {
    writeSaved(configPath, next);
  } catch (err) {
    savedDataProblem(`SkimpCode could not save your terminal settings: ${err.message}`);
  }
  return next;
}

/* ---------------- ANSI Truecolor & Layout Primitives ---------------- */

export function supportsColor() {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false;
  if (process.env.FORCE_COLOR === '0') return false;
  return true;
}

export function hexToRgb(hex) {
  const clean = String(hex || '#000000').replace(/^#/, '');
  const num = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function blendHex(hexA, hexB, ratio = 0.5) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratio));
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function fg(hex) {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
}

export function bg(hex) {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
}

export const RESET = '\x1b[0m';
export const BOLD = '\x1b[1m';
export const DIM = '\x1b[2m';
export const ITALIC = '\x1b[3m';
export const UNDERLINE = '\x1b[4m';
export const NO_BOLD = '\x1b[22m';
export const NO_ITALIC = '\x1b[23m';
export const NO_UNDERLINE = '\x1b[24m';

export function paint(text, { color, background, bold, dim, italic, underline } = {}) {
  let prefix = '';
  if (background) prefix += bg(background);
  if (color) prefix += fg(color);
  if (bold) prefix += BOLD;
  if (dim) prefix += DIM;
  if (italic) prefix += ITALIC;
  if (underline) prefix += UNDERLINE;
  if (!prefix) return String(text);
  return `${prefix}${text}${RESET}`;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_RE, '');
}

/**
 * Removes terminal control codes from text we did not write (replies, command output, file names),
 * so it can never move the cursor, touch the clipboard or drive the terminal.
 */
export function cleanText(str) {
  // eslint-disable-next-line no-control-regex
  return stripAnsi(str).replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');
}

const KEY_RE =
  /\b(?:c?sk-(?=[\w-]*\d)[\w-]{20,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,}|npm_\w{30,}|[rsw][kh](?:_live|_test|sec)_\w{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/g;
const KEY_LINE_RE = /^([+-]?\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*=["']?)([^\s"'$]{8,})/gm;

/** Shows API keys and passwords as dots of the same width, so they are safe on a shared screen or in a recording. */
export function maskSecrets(text) {
  return String(text ?? '')
    .replace(KEY_LINE_RE, (_, name, value) => `${name}${'•'.repeat(value.length)}`)
    .replace(KEY_RE, (key) => `${key.slice(0, 4)}${'•'.repeat(key.length - 4)}`);
}

/* ---------------- Clickable Text ---------------- */

// Clickable text is wrapped in zero-width markers that move with it through padding, cutting, scrolling and the
// message cache. `takeHits` then reads the real columns. The random id means no file or reply can fake a button.
const HIT = `\x1b]${randomUUID()};`;
const HIT_END = `${HIT}\x07`;

/** Marks `text` as clickable. Put `encodeURIComponent` around any file name or prompt in `action`. */
export function hit(action, text) {
  return `${HIT}${action}\x07${text}${HIT_END}`;
}

/** Keeps text readable but no longer clickable. */
export function dropHits(line) {
  return line.includes(HIT) ? takeHits(line, 0).line : line;
}

/**
 * Takes the markers out of one drawn row. Returns the plain row and its click zones in 1-based screen columns.
 * The zone under `mouse` gets the `hoverBg` background.
 */
export function takeHits(line, row, { mouse = null, hoverBg = '' } = {}) {
  if (!line.includes(HIT)) return { line, zones: [] };
  const [head, ...parts] = line.split(HIT);
  const zones = [];
  let out = head;
  let col = 1 + visibleWidth(head);
  for (const part of parts) {
    const at = part.indexOf('\x07');
    const action = part.slice(0, at);
    const text = part.slice(at + 1);
    const width = visibleWidth(text);
    const zone = { row, from: col, to: col + width - 1, action };
    if (action && width > 0) zones.push(zone);
    const hovered =
      hoverBg && action && mouse?.y === row && mouse.x >= zone.from && mouse.x <= zone.to && !/^(cursor|noop|row|pick|vline)\b/.test(action);
    out += hovered ? withHoverBg(text, bg(hoverBg), out) : text;
    col += width;
  }
  return { line: out, zones };
}

/** Repaints `text` on the hover background, then goes back to the background that was showing. */
function withHoverBg(text, hoverSeq, before) {
  // eslint-disable-next-line no-control-regex
  const backgrounds = /\x1b\[48;2;[\d;]+m/g;
  const last = `${before}${text}`.match(backgrounds)?.at(-1) || '';
  return `${hoverSeq}${text.replace(backgrounds, hoverSeq).replaceAll(RESET, `${RESET}${hoverSeq}`)}${last}`;
}

/** Approximates terminal display width for BMP + common wide/emoji code points. */
export function charDisplayWidth(codePoint) {
  if (codePoint === 0) return 0;
  if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
  // Combining diacritical marks & variation selectors
  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    codePoint === 0x200d
  ) {
    return 0;
  }
  // CJK & fullwidth / wide emoji ranges
  if (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1faff))
  ) {
    return 2;
  }
  return 1;
}

export function visibleWidth(str) {
  const plain = stripAnsi(str);
  let width = 0;
  for (const ch of plain) {
    width += charDisplayWidth(ch.codePointAt(0) || 0);
  }
  return width;
}

/** Slices an ANSI string cleanly to a max visible column width, preserving escape codes. */
export function truncateAnsi(str, maxCols, ellipsis = '…') {
  const s = String(str ?? '');
  if (maxCols <= 0) return '';
  if (visibleWidth(s) <= maxCols) return s;
  const ellW = ellipsis ? visibleWidth(ellipsis) : 0;
  const budget = Math.max(0, maxCols - ellW);
  let out = '';
  let used = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\x1b') {
      ANSI_RE.lastIndex = i;
      const m = ANSI_RE.exec(s);
      if (m && m.index === i) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const w = charDisplayWidth(cp);
    if (used + w > budget) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  // Cutting inside clickable text must not make the rest of the row clickable.
  const cutHit = out.lastIndexOf(HIT) > out.lastIndexOf(HIT_END) ? HIT_END : '';
  return `${out}${ellipsis}${cutHit}${RESET}`;
}

/** The part of a styled row between two screen columns, in the colors it had there. A wide character cut in half is left out. */
export function sliceAnsi(str, from, to) {
  const s = String(str ?? '');
  let styles = '';
  let out = '';
  let col = 0;
  let i = 0;
  while (i < s.length && col < to) {
    if (s[i] === '\x1b') {
      ANSI_RE.lastIndex = i;
      const m = ANSI_RE.exec(s);
      if (m?.index === i) {
        if (out) out += m[0];
        else styles = m[0] === RESET ? '' : styles + m[0];
        i += m[0].length;
        continue;
      }
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    const w = charDisplayWidth(ch.codePointAt(0));
    if (col >= from && col + w <= to) out += ch;
    col += w;
    i += ch.length;
  }
  return `${styles}${out}${RESET}`;
}

/** Pads a styled line to an exact visual width using the given surface background color. */
export function fillRow(content, width, surfaceBg) {
  const clipped = truncateAnsi(content, width, '');
  const w = visibleWidth(clipped);
  const pad = Math.max(0, width - w);
  const bgSeq = surfaceBg ? bg(surfaceBg) : '';
  // Re-apply surfaceBg after any internal RESET so every trailing space matches the surface!
  const normalized = surfaceBg ? clipped.replaceAll(RESET, `${RESET}${bgSeq}`) : clipped;
  return `${bgSeq}${normalized}${pad > 0 ? ' '.repeat(pad) : ''}${RESET}`;
}

/** Moves the colors of a styled row toward `color` by `amount`, 0 to 1. `layer` can limit it to `38` (text) or `48` (behind it). */
export function tintAnsi(line, color, amount, layer = '[34]8') {
  if (amount <= 0) return line;
  const to = hexToRgb(color);
  return line.replace(new RegExp(`\\x1b\\[(${layer});2;(\\d+);(\\d+);(\\d+)m`, 'g'), (_, kind, ...rgb) => {
    const mixed = to.map((v, i) => Math.round(Number(rgb[i]) + (v - rgb[i]) * Math.min(1, amount)));
    return `\x1b[${kind};2;${mixed.join(';')}m`;
  });
}

/** A row with something at each end. The left side is cut when both do not fit. */
export function lrRow(left, right, width, surfaceBg) {
  const rw = visibleWidth(right);
  const clippedLeft = truncateAnsi(left, Math.max(0, width - rw - (rw > 0 ? 1 : 0)), '…');
  const gap = Math.max(0, width - visibleWidth(clippedLeft) - rw);
  return fillRow(`${clippedLeft}${bg(surfaceBg)}${' '.repeat(gap)}${right}`, width, surfaceBg);
}

/** A small clickable button. Ends on the `surface` background. */
export function button(label, action, theme, surface, color = theme.text) {
  return `${hit(action, `${bg(theme.bgHighlight)}${fg(color)} ${label} `)}${bg(surface)}`;
}

export function fmtElapsed(ms) {
  if (!ms || ms < 100) return '0.1s';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Word-wraps plain text to fit within `maxCols`. */
export function wrapPlainText(text, maxCols) {
  const width = Math.max(4, maxCols);
  const out = [];
  for (const rawLine of String(text ?? '').split('\n')) {
    if (!rawLine) {
      out.push('');
      continue;
    }
    let line = '';
    let lineW = 0;
    const words = rawLine.split(/(\s+)/);
    for (const token of words) {
      if (!token) continue;
      const tokW = visibleWidth(token);
      if (lineW + tokW <= width) {
        line += token;
        lineW += tokW;
        continue;
      }
      if (line.trimEnd().length > 0) {
        out.push(line.trimEnd());
        line = '';
        lineW = 0;
      }
      if (token.trim() === '') continue;
      if (tokW <= width) {
        line = token;
        lineW = tokW;
      } else {
        // Hard-break long tokens (URLs, file paths, hashes)
        for (const ch of token) {
          const cw = charDisplayWidth(ch.codePointAt(0) || 0);
          if (lineW + cw > width && line.length > 0) {
            out.push(line);
            line = '';
            lineW = 0;
          }
          line += ch;
          lineW += cw;
        }
      }
    }
    out.push(line);
  }
  return out;
}

/** Formats token counts cleanly (e.g. `1.4k`, `12.8k`, `420`). */
export function fmtTokens(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

/**
 * Iconic OpenCode-inspired blocky half-block wordmark for `SKIMPCODE`.
 * `SKIMP` renders in muted slate, `CODE` renders in crisp bright white/accent.
 */
export const LOGO_FULL = Object.freeze([
  ['▄████ ██ ▄█ ██ █▄ ▄█ ████▄ ', ' ▄████ ▄███▄ ████▄ █████'],
  ['██▄▄  ███▀  ██ ██▀██ ██ ██ ', ' ██    ██ ██ ██ ██ ██▄▄ '],
  [' ▀▀██ ██▀▄  ██ ██ ██ ████▀ ', ' ██    ██ ██ ██ ██ ██▀▀ '],
  ['████▀ ██ ▀█ ██ ██ ██ ██    ', ' ▀████ ▀███▀ ████▀ █████'],
]);

export const LOGO_COMPACT = Object.freeze([
  ['SKIMP', 'CODE'],
]);
