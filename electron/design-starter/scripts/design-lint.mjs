#!/usr/bin/env node
/**
 * Design lint: finds in the code what makes a page look generated or break, and reads what a project
 * already has (tokens, fonts, icons, parts) so a model reuses it.
 *
 * SkimpCode imports this file. The starter ships it too, so `npm run build` stops on a blocker:
 *   node scripts/design-lint.mjs [dir = src] [--json]
 *
 * A false blocker costs an unwanted edit, so a rule that cannot be sure warns or says nothing.
 * `design-check-ignore` in a comment on the line, or on the line above, silences that line.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {{ ruleId: string, severity: 'blocker' | 'warning', message: string, fix?: string, sourceLoc?: string, ownerComponent?: string }} UIViolation
 * @typedef {{ name: string, value: string, kind: 'color' | 'space' | 'radius' | 'font' | 'ease' | 'shadow' | 'other', file: string }} Token
 */

const MAX_FILE = 400 * 1024;
const MAX_ENTRIES = 4000;
const MAX_STYLES = 40;
const MAX_STYLE = 200 * 1024;
const MAX_TOKENS = 200;
const MAX_COMPONENTS = 40;
const MIN_COLOR_TOKENS = 6;
const PHONE = 360;
const SPLIT_SCREEN = 768;

// ---------------------------------------------------------------- small helpers

const slash = (path) => path.replace(/\\/g, '/');
const blank = (text) => text.replace(/[^\n]/g, ' ');
const px = (text) => { const m = /^(-?[\d.]+)(px|rem)$/.exec(text.trim()); return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : null; };
const list = (items, joiner = 'and') => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${joiner} ${items.at(-1)}`);
const quote = (text) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return `"${flat.length > 60 ? `${flat.slice(0, 59)}…` : flat}"`;
};

const SHUT = { '(': ')', '[': ']', '{': '}' };

function stringEnd(text, from) {
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === text[from]) return i;
    else if (text[i] === '\n' && text[from] !== '`') return i; // never closed
  }
  return text.length;
}

/** Where the bracket at `from` closes, or -1. */
function closing(text, from) {
  const open = text[from];
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') i = stringEnd(text, i);
    else if (c === open) depth++;
    else if (c === SHUT[open] && --depth === 0) return i;
  }
  return -1;
}

/** Splits at a separator that is not inside brackets. */
function split(text, separator) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] in SHUT) i = Math.max(i, closing(text, i));
    else if (separator.test(text[i])) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  return [...parts, text.slice(from)].map((part) => part.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- colours

const COLOR = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|hwb|(?:ok)?lab|(?:ok)?lch)\((?:[^()]|\([^()]*\))*\)/gi;

/** Colour literals in a value. `rgb(var(--ink) / 50%)` is made from a token and `var(--ink, #123)` uses one, so neither is raw. */
function rawColors(value) {
  const bare = value.replace(/url\([^)]*\)|"[^"]*"|'[^']*'|var\(\s*--[\w-]+\s*,(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi, '');
  return (bare.match(COLOR) ?? []).filter((color) => !/var\(|\bfrom\b|[$\0@]/.test(color));
}

function fromRgb(rgb) {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** A colour as [L, a, b, alpha] in OKLab, where distance matches what the eye sees. Null when it cannot be worked out (lab, lch and hwb are too rare). */
function oklab(text) {
  const named = { white: '#fff', black: '#000' }[text.toLowerCase()] ?? text.trim();
  const hex = /^#([\da-f]{3,8})$/i.exec(named)?.[1];
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const [r, g, b, a = 255] = full.match(/../g).map((c) => parseInt(c, 16));
    return [...fromRgb([r / 255, g / 255, b / 255]), a / 255];
  }
  const [, name, inner] = /^(rgb|hsl|oklab|oklch)a?\(([^()]*)\)$/i.exec(named) ?? [];
  if (!inner) return null;
  const parts = inner.split(/[\s,/]+/).filter(Boolean);
  const num = (i, full) => (parts[i]?.endsWith('%') ? (parseFloat(parts[i]) / 100) * full : parts[i] === 'none' ? 0 : parseFloat(parts[i]));
  const alpha = parts.length > 3 ? num(3, 1) : 1;
  const hue = (i) => (num(i, 360) * Math.PI) / 180;
  let lab;
  if (name.toLowerCase() === 'rgb') lab = fromRgb([0, 1, 2].map((i) => num(i, 255) / 255));
  else if (name.toLowerCase() === 'hsl') {
    const [h, s, l] = [num(0, 360), num(1, 1), num(2, 1)];
    lab = fromRgb([0, 8, 4].map((n) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }));
  } else if (name.toLowerCase() === 'oklab') lab = [num(0, 1), num(1, 0.4), num(2, 0.4)];
  else lab = [num(0, 1), num(1, 0.4) * Math.cos(hue(2)), num(1, 0.4) * Math.sin(hue(2))];
  return [...lab, alpha].some(Number.isNaN) ? null : [...lab, alpha];
}

/** Tokens such as `--ink: 20 20 21` hold only the channels. Gives the colour and how to write it with an alpha. */
function channels(name, value) {
  if (/^\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}$/.test(value)) return { lab: oklab(`rgb(${value})`), use: (a) => (a < 1 ? `rgba(var(${name}), ${a})` : `rgb(var(${name}))`) };
  if (/^[\d.]+(?:deg)?\s+[\d.]+%\s+[\d.]+%$/.test(value)) return { lab: oklab(`hsl(${value})`), use: (a) => (a < 1 ? `hsl(var(${name}) / ${a})` : `hsl(var(${name}))`) };
  if (/^\d{1,3}\s+\d{1,3}\s+\d{1,3}$/.test(value) && /colou?r|rgb|bg|text|ink|surface|accent|border|primary|muted/.test(name)) return { lab: oklab(`rgb(${value})`), use: (a) => (a < 1 ? `rgb(var(${name}) / ${a})` : `rgb(var(${name}))`) };
  return null;
}

// ---------------------------------------------------------------- style sheets

/**
 * A style sheet as a flat list of blocks with nesting resolved. Comments are blanked, not cut, so every
 * offset still fits the text. Broken CSS gives fewer blocks, never an error.
 */
function parseCss(text, scss = false) {
  const css = text.replace(scss ? /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|url\([^)"']*\)|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g : /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (m[0] === '/' ? blank(m) : m));
  const blocks = [{ sels: [''], at: [], decls: [], pos: 0 }];
  const open = [blocks[0]];
  let from = 0;
  const declare = (to) => {
    const m = /^(\s*)(@[\w-]+(?=\s)|[-$\w]+(?=\s*:))\s*:?([\s\S]*)$/.exec(css.slice(from, to));
    if (m) open.at(-1).decls.push({ prop: /^(?:--|\$)/.test(m[2]) ? m[2] : m[2].toLowerCase(), value: m[3].trim(), pos: from + m[1].length, valuePos: to - m[3].trimStart().length });
    from = to + 1;
  };
  const special = /["'(;{}]|#\{/g;
  for (let m = special.exec(css); m; m = special.exec(css)) {
    const i = m.index;
    const c = m[0];
    if (c === '"' || c === "'") special.lastIndex = stringEnd(css, i) + 1;
    else if (c === '(') special.lastIndex = Math.max(i, closing(css, i)) + 1;
    else if (c === '#{') special.lastIndex = Math.max(i + 1, closing(css, i + 1)) + 1;
    else if (c === ';') declare(i);
    else if (c === '}') { declare(i); if (open.length > 1) open.pop(); }
    else if (c === '{') {
      const raw = css.slice(from, i);
      const head = raw.trim().replace(/\s+/g, ' ');
      const outer = open.at(-1);
      const sels = head[0] === '@' ? outer.sels : split(head, /,/).flatMap((sel) => outer.sels.map((up) => (sel.includes('&') ? sel.replaceAll('&', up) : `${up} ${sel}`.trim()))).slice(0, 40);
      const block = { sels, at: head[0] === '@' ? [...outer.at, head] : outer.at, decls: [], pos: from + raw.length - raw.trimStart().length };
      blocks.push(block);
      open.push(block);
      from = i + 1;
    }
  }
  declare(css.length);
  return blocks;
}

const inside = (block, name) => block.at.some((at) => name.test(at));
const RESPONSIVE = /^@(?:media|container|include)/;
const NOT_A_RULE = /^@(?:(?:-\w+-)?keyframes|font-face|property|page|counter-style)/;

// ---------------------------------------------------------------- tokens

const ROOT_SELECTOR = /^(?:\*|:root|:host|html|body|\.(?:dark|light)\b|[.[][\w-]*theme|\[data-)/;

/** Follows `var()` to the value behind it. */
function resolved(value, values, depth = 0) {
  if (depth > 6 || !value.includes('var(')) return value;
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g, (all, name, other) => (values.has(name) ? resolved(values.get(name), values, depth + 1) : other?.trim() ?? all));
}

function kindOf(name, value) {
  const n = name.toLowerCase();
  if (/^(?:white|black)$/i.test(value) || channels(n, value) || /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))$/i.test(value)) return 'color';
  if (/shadow|elevation/.test(n)) return 'shadow';
  if (/radius|rounded|corner/.test(n)) return 'radius';
  if (/ease|easing|curve/.test(n) || /^(?:cubic-bezier|linear)\(/.test(value)) return 'ease';
  if (/font(?!-(?:size|weight))|typeface|family/.test(n)) return 'font';
  if (/spac(?:e|ing)|gap|gutter|pad/.test(n)) return 'space';
  return 'other';
}

/** Custom properties set for the whole page, @theme values, and top-level SCSS variables. */
function tokensIn(blocks, file) {
  return blocks.flatMap((block) => {
    if (inside(block, NOT_A_RULE)) return [];
    const shared = inside(block, /^@theme/) || block.sels.some((sel) => ROOT_SELECTOR.test(sel));
    return block.decls.filter((d) => d.value && !d.prop.includes('*') && (d.prop.startsWith('--') ? shared : d.prop.startsWith('$') && block === blocks[0]))
      .map((d) => ({ name: d.prop, value: d.value.replace(/\s*!default$/, ''), file }));
  });
}

/** The colours of a Tailwind config, read as text: `{ ink: { 500: '#123' } }` gives `ink-500`. */
function configColors(text, file) {
  const found = [];
  const read = (from, prefix) => {
    const end = closing(text, from);
    const item = /(['"]?)([\w-]+)\1\s*:\s*(?:(['"`])([^'"`\n]*)\3|(\{))/g;
    item.lastIndex = from + 1;
    for (let m = item.exec(text); m && m.index < end; m = item.exec(text)) {
      const name = m[2] === 'DEFAULT' ? prefix : [prefix, m[2]].filter(Boolean).join('-');
      if (m[5]) { read(item.lastIndex - 1, name); item.lastIndex = Math.max(item.lastIndex, closing(text, item.lastIndex - 1)); }
      else if (m[4]) found.push({ name, value: m[4], file });
    }
  };
  const start = /\bcolors\s*:\s*\{/.exec(text);
  if (start) read(start.index + start[0].length - 1, '');
  return found;
}

/** The app or package a file belongs to: the closest folder with a package.json or an index.html, '' for the root. */
const homeOf = (path, homes) => homes.reduce((best, home) => (home.length > best.length && path.startsWith(`${home}/`) ? home : best), '');

/** A style sheet reaches the files of its own app. One in `packages/` is shared. */
const reaches = (sheet, path, homes) => { const home = homeOf(sheet, homes); return !home || /(?:^|\/)packages\//.test(home) || path.startsWith(`${home}/`); };

/** First definition in an app wins: the page's own value, not the one a theme puts over it. */
function finishTokens(raw, homes = []) {
  const values = new Map();
  for (const token of raw) if (!values.has(token.name)) values.set(token.name, token.value);
  const seen = new Set();
  const key = (token) => `${homeOf(token.file, homes)}\n${token.name}`;
  return raw.filter((token) => !seen.has(key(token)) && seen.add(key(token))).map((token) => ({ name: token.name, value: token.value, kind: kindOf(token.name, resolved(token.value, values)), file: token.file }));
}

/** The colour tokens that can be compared with a literal, and how to write each one. */
function paletteOf(tokens) {
  const values = new Map(tokens.map((token) => [token.name, token.value]));
  return tokens.filter((token) => token.kind === 'color').flatMap((token) => {
    const alias = /^var\((--[\w-]+)\)$/.exec(token.value)?.[1];
    if (alias && !token.name.startsWith('--color-')) return [];
    const parts = channels(token.name, resolved(token.value, values));
    const lab = parts?.lab ?? oklab(resolved(token.value, values));
    if (!lab) return [];
    const name = token.name.startsWith('--color-') && alias && values.has(alias) ? alias : token.name;
    const utility = token.name.startsWith('--color-') ? token.name.slice(8) : token.name.startsWith('--') || token.name.startsWith('$') ? null : token.name;
    const source = parts ? channels(name, resolved(token.value, values)) : null;
    return [{ name, lab, utility, anyAlpha: Boolean(parts), use: source ? source.use : () => (/^(?:--)/.test(name) ? `var(${name})` : name) }];
  });
}

const ROLE = [
  [/^(?:color|text|fill|caret)/, /text|fore|fg|ink|label|(?:^|-)on-|content/],
  [/^(?:background|bg|from|via|to)/, /back|bg|surface|card|panel|paper|muted|accent|primary/],
  [/border|outline|divide|ring|stroke/, /border|line|rule|stroke|ring|divider/],
];

const STATUS_TOKEN = /destructive|danger|error|warn|success|fail|state|status|info|diff|syntax|chart/;

/** The token closest to a literal, or null when none is close. Prefers one meant for the same job. */
function nearest(palette, literal, prop) {
  const want = oklab(literal);
  const role = ROLE.find(([job]) => job.test(prop))?.[1];
  let best = null;
  for (const token of want ? palette : []) {
    if (STATUS_TOKEN.test(token.name) && Math.hypot(want[1], want[2]) < 0.03) continue; // white is not "destructive-foreground"
    const alpha = token.anyAlpha ? 0 : Math.abs(token.lab[3] - want[3]);
    const far = Math.hypot(token.lab[0] - want[0], token.lab[1] - want[1], token.lab[2] - want[2]) + alpha / 4;
    if (far > 0.035) continue;
    const same = far < 0.004;
    const score = far + (same ? 0 : 1) - (role?.test(token.name) ? 0.5 : 0);
    if (!best || score < best.score) best = { ...token, same, score, text: token.use(Number(want[3].toFixed(2))) };
  }
  return best;
}

// ---------------------------------------------------------------- reading a project

const SKIPPED_DIR = /^(?:node_modules|dist(?:[-_].*)?|.+-unpacked|build|out|coverage|vendor|\..+)$/;
const LIKELY_DIR = /^(?:src|app|apps|web|www|site|client|frontend|packages|pages|public|components|styles?|css|assets|lib|ui)$/;
const JS_PAGE = /(?:^|\/)(?:components?|pages|views|screens|containers|layouts|sections|features)\/|(?:^|\/)app\/(?:.*\/)?(?:page|layout|template|loading|error|not-found)\.js$|(?:^|\/)(?:App|_app|_document)\.js$|(?:^|\/)src\/(?:.*\/)?[A-Z]\w*\.js$/;
const JS_CODE = /(?:^|\/)(?:api|server|models?|controllers?|services?|utils?|lib|hooks|stores?|middleware)\//;
const NOT_UI = /(?:^|\/)(?:__\w+__|tests?|e2e|cypress|stories|generated|third[-_]party)\/|[.\-_](?:test|spec|stories|story|generated|gen|min)\.[a-z]+$/i;

/** Files whose look can change. Not tests, stories, generated, vendored or build output. A `.js` counts where pages or components live. */
export function isUiFile(path) {
  const file = slash(path);
  return (/\.(?:tsx|jsx|html|css|scss|vue|svelte|astro)$/i.test(file) || (/\.js$/.test(file) && JS_PAGE.test(file) && !JS_CODE.test(file))) && !NOT_UI.test(file) && !file.split('/').slice(0, -1).some((dir) => SKIPPED_DIR.test(dir) && !/^\.\.?$/.test(dir));
}

/** Files under a folder, nearest first, with folders that usually hold the interface ahead of the rest. */
function walk(root, limit = MAX_ENTRIES) {
  const files = [];
  const likely = [''];
  const other = [];
  for (let seen = 0; seen < limit;) {
    const dir = likely.shift() ?? other.shift();
    if (dir === undefined) break;
    let entries = [];
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { /* not readable: skip it */ }
    for (const entry of entries) {
      if (++seen > limit) break;
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isFile()) files.push(path);
      else if (entry.isDirectory() && !SKIPPED_DIR.test(entry.name)) ((dir && !other.includes(dir) && LIKELY_DIR.test(path.split('/')[0])) || LIKELY_DIR.test(entry.name) ? likely : other).push(path);
    }
  }
  return files;
}

const ICON_PACKAGES = ['lucide-react', '@phosphor-icons/react', '@heroicons/react', '@tabler/icons-react', '@radix-ui/react-icons', '@remixicon/react', '@hugeicons/react', 'iconoir-react', 'react-icons', 'react-feather', '@fortawesome/react-fontawesome', '@mui/icons-material', '@ant-design/icons', '@fluentui/react-icons', '@iconify/react', 'phosphor-react', 'lucide-vue-next', '@lucide/vue', '@heroicons/vue', '@tabler/icons-vue', '@phosphor-icons/vue', '@iconify/vue', 'lucide-svelte', '@lucide/svelte', 'phosphor-svelte', '@tabler/icons-svelte', '@lucide/astro', 'astro-icon'];

function frameworkOf(deps, scripts, siblings) {
  if (deps.next && (siblings.some((file) => /^next\.config\./.test(file)) || /\bnext (?:dev|build|start)\b/.test(scripts))) return 'next';
  if (deps.astro) return 'astro';
  if (deps.svelte || deps['@sveltejs/kit']) return 'svelte';
  if (deps.vue || deps.nuxt) return 'vue';
  return deps.react || deps.preact ? 'react' : null;
}

/** What the project already has, so a model reuses it. Synchronous, bounded, never throws. */
export function readDesignSystem(root) {
  const system = {
    web: false, empty: false, framework: null, tailwind: false, tokenFiles: [], tokens: [], fonts: [], icons: null,
    componentDir: null, components: [], motionManifest: null, reference: null, look: null,
    // What the lint needs to know about files a change did not touch.
    globalFocus: false, globalReducedMotion: false, imageRules: [], stateFiles: [], homes: [],
  };
  try { readInto(system, root); } catch { /* a folder that cannot be read has nothing to reuse */ }
  return system;
}

function readInto(system, root) {
  const read = (file, max = MAX_STYLE) => { try { return statSync(join(root, file)).size <= max ? readFileSync(join(root, file), 'utf8') : ''; } catch { return ''; } };
  const top = readdirSync(root);
  // Notes for agents (AGENTS.md, CLAUDE.md) do not make a folder a project.
  system.empty = top.every((name) => /^\.|^(?:readme|licen[cs]e|agents|gemini|claude\w*)(?:\.\w+)?$/i.test(name));
  const files = walk(root);
  system.homes = [...new Set(files.filter((path) => /\/(?:package\.json|index\.html)$/.test(path)).map((path) => path.slice(0, path.lastIndexOf('/'))))];

  const fonts = [];
  for (const file of files.filter((path) => basename(path) === 'package.json' && path.split('/').length <= 4).slice(0, 40)) {
    let pkg;
    try { pkg = JSON.parse(read(file)); } catch { continue; }
    const deps = { ...pkg?.peerDependencies, ...pkg?.devDependencies, ...pkg?.dependencies };
    const dir = file.slice(0, -'package.json'.length);
    system.framework ??= frameworkOf(deps, JSON.stringify(pkg?.scripts ?? {}), files.filter((path) => path.startsWith(dir)).map((path) => path.slice(dir.length)));
    system.tailwind ||= Object.keys(deps).some((name) => /^(?:tailwindcss|@tailwindcss\/(?:vite|postcss|cli|browser))$/.test(name));
    system.icons ??= ICON_PACKAGES.find((name) => deps[name]) ?? null;
    for (const name of Object.keys(deps)) if (/^@fontsource/.test(name)) fonts.push(name.split('/')[1].replace(/(^|-)(\w)/g, (_, dash, c) => (dash ? ' ' : '') + c.toUpperCase()));
  }

  const pages = files.filter((path) => /\.html$/i.test(path) && isUiFile(path));
  if (!system.framework && pages.length) system.framework = 'html';
  system.web = system.framework !== null;

  // The files that wrap every page: they hold <html>, the font loader and the motion settings.
  for (const file of [...pages.slice(0, 3), ...files.filter((path) => /(?:^|\/)(?:(?:layout|_document|_app|App|main|index|providers)\.[jt]sx|(?:layout|_document|_app|App)\.js)$|\.astro$/.test(path) && isUiFile(path)).slice(0, 8)]) {
    const text = read(file);
    system.look ??= /<html\b[^>]*\bdata-look=["'{`]+([\w-]+)/.exec(text)?.[1] ?? null;
    system.tailwind ||= /cdn\.tailwindcss\.com|@tailwindcss\/browser/.test(text);
    system.globalReducedMotion ||= /<MotionConfig\b[^>]*\breducedMotion=/.test(text);
    for (const [, family] of text.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/g)) for (const [, name] of family.matchAll(/family=([^:&]+)/g)) fonts.push(name.replace(/\+/g, ' '));
    for (const [, names] of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]next\/font\/google['"]/g)) fonts.push(...names.split(',').map((name) => name.trim().split(/\s/)[0].replace(/_/g, ' ')).filter(Boolean));
  }

  const raw = [];
  const byName = (path) => (/token|theme|variable|global|palette|colou?r/i.test(basename(path)) ? 0 : /^(?:app|main|index|styles?)\./i.test(basename(path)) ? 1 : 2);
  const styles = files.filter((path) => /\.(?:css|scss)$/i.test(path) && isUiFile(path));
  for (const file of styles.map((path, i) => [byName(path) + (homeOf(path, system.homes) ? 3 : 0), i, path]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, MAX_STYLES).map((row) => row[2])) {
    const text = read(file);
    system.tailwind ||= /@import\s+["']tailwindcss|@tailwind\s+base/.test(text);
    const blocks = parseCss(text, /\.scss$/i.test(file));
    raw.push(...tokensIn(blocks, file));
    readGlobals(system, blocks);
    for (const block of blocks) {
      const face = block.at.some((at) => at.startsWith('@font-face'));
      if (face || block.sels.some((sel) => /^(?::root|html|body)$/.test(sel))) for (const d of block.decls) if (d.prop === 'font-family') fonts.push(d.value);
    }
  }
  const config = files.filter((path) => /(?:^|\/)tailwind\.config\.[cm]?[jt]s$/.test(path));
  system.tailwind ||= config.length > 0;
  for (const file of config.slice(0, 4)) raw.push(...configColors(read(file), file));

  const tokens = finishTokens(raw, system.homes);
  const order = ['color', 'space', 'radius', 'font', 'ease', 'shadow', 'other'];
  system.tokens = tokens.length <= MAX_TOKENS ? tokens : tokens.map((token, i) => [order.indexOf(token.kind), i, token]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, MAX_TOKENS).map((row) => row[2]);
  const counts = new Map();
  for (const token of raw) counts.set(token.file, (counts.get(token.file) ?? 0) + 1);
  system.tokenFiles = [...counts].sort((a, b) => Number(homeOf(a[0], system.homes) !== '') - Number(homeOf(b[0], system.homes) !== '') || b[1] - a[1]).map(([file]) => file); // the root app first

  const values = new Map(tokens.map((token) => [token.name, token.value]));
  for (const token of tokens) if (token.kind === 'font') fonts.push(resolved(token.value, values));
  system.fonts = [...new Set(fonts.map((font) => font.split(',')[0].replace(/["']/g, '').trim()).filter((font) => font && !/^(?:var\(|inherit|system-ui|ui-|-apple|sans-serif|serif|monospace)/i.test(font)))].slice(0, 8);

  readParts(system, files);
}

/** Page-wide rules that settle a question for every file: a focus style, a reduced-motion switch, sized pictures. */
function readGlobals(system, blocks) {
  for (const block of blocks) {
    if (inside(block, /^@(?:-\w+-)?keyframes/) || !block.decls.length) continue;
    system.globalFocus ||= block.sels.some((sel) => /:focus-visible/.test(sel) && !/[.#]|:not\(:focus-visible/.test(sel)) && block.decls.some((d) => !hidesOutline(d));
    system.globalReducedMotion ||= inside(block, /prefers-reduced-motion/) && block.sels.some((sel) => /^(?:\*|:root|html|body)/.test(sel));
    if (block.decls.some((d) => /^(?:height|aspect-ratio|block-size)$/.test(d.prop) && d.value !== 'auto')) for (const sel of block.sels) if (/(?:^|[\s>+~(])img\b[^\s>+~]*$/.test(sel) && system.imageRules.length < 100) system.imageRules.push(sel);
  }
}

function readParts(system, files) {
  const parts = files.filter((path) => /\.(?:tsx|jsx|js|vue|svelte|astro)$/i.test(path) && isUiFile(path));
  const dirs = new Map();
  for (const path of parts) {
    const dir = /^(?:.*\/)?components(?:\/ui)?(?=\/)/.exec(path)?.[0];
    if (dir) dirs.set(dir, [...(dirs.get(dir) ?? []), path]);
  }
  const [dir, inDir] = [...dirs].sort((a, b) => Number(b[0].endsWith('/ui')) - Number(a[0].endsWith('/ui')) || b[1].length - a[1].length)[0] ?? [null, []];
  system.componentDir = dir;
  const names = inDir.map((path) => path.slice(dir.length + 1).split('/')).filter((path) => path.length <= 2)
    .map((path) => (path.length === 2 && /^index\./.test(path[1]) ? path[0] : path.at(-1).replace(/\.\w+$/, '')))
    .filter((name) => !/^index$/.test(name)).map((name) => name.replace(/(?:^|[-_.])(\w)/g, (_, c) => c.toUpperCase()));
  system.components = [...new Set(names)].slice(0, MAX_COMPONENTS);
  system.motionManifest = files.find((path) => /(?:^|\/)components\/motion\/manifest\.json$/.test(path)) ?? null;
  system.reference = files.find((path) => basename(path) === 'ReferenceHero.tsx') ?? null;
  system.stateFiles = files.filter((path) => /(?:^|\/)(?:loading|error|global-error)\.[jt]sx?$/.test(path)).slice(0, 200);
}

// ---------------------------------------------------------------- one shape for elements, from JSX or from HTML

/**
 * Attribute: { parts: [{ text, pos }], open }. `parts` is every literal piece, `open` means there is more that
 * the code alone does not show. In a piece, \0 marks a cut made by an expression.
 * Element: { tag, native, pos, end, attrs, spread, kids, parent, mapped }. `native` is the HTML tag, or null for a component.
 */
function newElement(tag, native, pos, parent) {
  return { tag, native, pos, end: pos, attrs: Object.create(null), spread: false, kids: [], parent, mapped: false };
}

const known = (attr) => (attr && !attr.open && !attr.bare ? attr.parts.map((part) => part.text).join('') : null);
const has = (attr) => Boolean(attr) && (attr.open || attr.parts.some((part) => part.text.trim()));

function mergeAttr(el, name, attr) {
  const old = el.attrs[name];
  el.attrs[name] = old ? { parts: [...old.parts, ...attr.parts], open: old.open || attr.open } : attr;
}

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const SELF_ENDING = /^(?:li|p|option|tr|td|th|dt|dd)$/;

/** HTML, Vue, Svelte and Astro markup. Text inside `{ }` is code, so it is blanked and counts as unknown. */
function readMarkup(text, ext) {
  const page = { els: [], strings: [], sheets: [], copy: [], imports: new Map() };
  const braces = ext !== 'html';
  let src = text.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  if (ext === 'astro') src = src.replace(/^\s*---\r?\n[\s\S]*?\n---/, blank);
  const root = newElement('', null, 0, null);
  let el = root;
  const depth = new Map([[root, 0]]);
  const addText = (from, to) => {
    let out = '';
    for (let i = from; i < to; i++) {
      if (braces && src[i] === '{') {
        if (!depth.get(el) && !/^\{\s*[#:/]|^\{@(?:const|debug)/.test(src.slice(i, i + 8))) el.kids.push({ unknown: true });
        depth.set(el, depth.get(el) + 1);
      }
      out += depth.get(el) ? ' ' : src[i];
      if (braces && src[i] === '}' && depth.get(el)) depth.set(el, depth.get(el) - 1);
    }
    if (out.trim()) el.kids.push({ text: out, pos: from });
  };
  const tag = /<(\/?)([a-zA-Z][\w:.-]*)/g;
  let from = 0;
  for (let m = tag.exec(src); m; m = tag.exec(src)) {
    addText(from, m.index);
    if (m[1]) {
      const stop = src.indexOf('>', tag.lastIndex);
      from = tag.lastIndex = stop < 0 ? src.length : stop + 1;
      let up = el;
      while (up.parent && up.tag !== m[2]) up = up.parent;
      if (up.parent) { up.end = from; el = up.parent; }
      continue;
    }
    if (SELF_ENDING.test(m[2]) && el.tag === m[2] && el.parent) { el.end = m.index; el = el.parent; }
    const native = ext === 'html' ? m[2].toLowerCase() : /^[a-z][a-z\d]*$/.test(m[2]) ? m[2] : null;
    const node = newElement(m[2], native, m.index, el);
    const [after, closed] = readAttributes(src, tag.lastIndex, node, braces);
    node.end = from = tag.lastIndex = after;
    el.kids.push(node);
    page.els.push(node);
    if (/^(?:script|style)$/i.test(m[2]) && !closed) {
      const length = src.slice(after).search(new RegExp(`</${m[2]}`, 'i'));
      const stop = length < 0 ? src.length : after + length;
      if (/^style$/i.test(m[2])) page.sheets.push({ blocks: parseCss(src.slice(after, stop), /scss/.test(known(node.attrs.lang) ?? '')), offset: after });
      node.end = from = tag.lastIndex = stop;
    } else if (!closed && !VOID.test(m[2])) { el = node; depth.set(node, 0); }
  }
  addText(from, src.length);
  for (const node of page.els) for (const attr of Object.values(node.attrs)) for (const part of attr.parts) page.strings.push(part);
  return page;
}

const quoted = (text, pos) => [...text.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map((m) => ({ text: m[2].replace(/\$\{[^}]*\}/g, (hole) => '\0'.repeat(hole.length)), pos: pos + m.index + 1 }));

/** Reads attributes from `i`. Returns where the tag ends and whether it closed itself. */
function readAttributes(src, i, el, braces) {
  const space = /\s*/y;
  const word = /[^\s=>/]+/y;
  const skip = () => { space.lastIndex = i; space.exec(src); i = space.lastIndex; };
  for (;;) {
    skip();
    if (i >= src.length) return [i, false];
    if (src[i] === '>') return [i + 1, false];
    if (src[i] === '/') { if (src[i + 1] === '>') return [i + 2, true]; i++; continue; }
    if (braces && src[i] === '{') {
      const end = closing(src, i);
      const inner = src.slice(i + 1, end < 0 ? src.length : end).trim();
      if (/^\w+$/.test(inner)) mergeAttr(el, inner.toLowerCase(), { parts: [], open: true });
      else el.spread = true;
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    word.lastIndex = i;
    const key = word.exec(src)?.[0];
    if (!key) { i++; continue; }
    i += key.length;
    skip();
    let attr = { parts: [], open: false, bare: true };
    const bound = /^(?::|v-bind:|bind:|@|v-on:|on:)/.test(key);
    if (src[i] === '=') {
      i++;
      skip();
      const from = i;
      if (src[i] === '"' || src[i] === "'") {
        const end = src.indexOf(src[i], i + 1);
        i = end < 0 ? src.length : end + 1;
        const text = src.slice(from + 1, end < 0 ? src.length : end);
        if (bound) attr = { parts: quoted(text, from + 1), open: true };
        else if (braces && text.includes('{')) attr = { parts: [{ text: text.replace(/\{[^}]*\}/g, (hole) => '\0'.repeat(hole.length)), pos: from + 1 }, ...quoted(text, from + 1)], open: true };
        else attr = { parts: [{ text, pos: from + 1 }], open: false };
      } else if (braces && src[i] === '{') {
        const end = closing(src, i);
        i = end < 0 ? src.length : end + 1;
        attr = { parts: quoted(src.slice(from, i), from), open: true };
      } else {
        while (i < src.length && !/[\s>]/.test(src[i])) i++;
        attr = { parts: [{ text: src.slice(from, i), pos: from }], open: false };
      }
    }
    const name = key.toLowerCase().replace(/^(?::|v-bind:|bind:)/, '').replace(/^classname$/, 'class');
    if (/^v-bind$/.test(name)) el.spread = true;
    else if (/^class:/.test(name)) mergeAttr(el, 'class', { parts: [{ text: name.slice(6), pos: i }], open: false });
    else if (/^(?:v-html|v-text|set:html|set:text)$/.test(name)) el.kids.push({ unknown: true });
    else mergeAttr(el, name, attr);
  }
}

// ---------------------------------------------------------------- JSX

let cachedTs;
/** The parser for JSX, or null when TypeScript is not installed. Then only styles and HTML are checked. */
async function loadTypeScript() {
  if (cachedTs === undefined) {
    try { const mod = await import('typescript'); cachedTs = mod.default ?? mod; } catch { cachedTs = null; }
    if (typeof cachedTs?.createSourceFile !== 'function') cachedTs = null;
  }
  return cachedTs;
}

const CLASS_HELPER = /^(?:clsx|cn|cx|cva|tv|classnames|classNames|twMerge|twJoin)$/;

function readJsx(ts, path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX);
  const page = { els: [], strings: [], sheets: [], copy: [], imports: new Map(), file, ts };
  const consts = new Map();
  const made = new Map();
  const bare = (node) => { while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))) node = node.expression; return node; };

  /** A literal, or one piece of a template, with \0 where an expression cuts it. */
  const piece = (node) => {
    const start = node.getStart(file);
    const cutBefore = node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail;
    const cutAfter = node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle;
    return { text: (cutBefore ? '\0' : '') + text.slice(start + 1, node.getEnd() - (cutAfter ? 2 : 1)) + (cutAfter ? '\0' : ''), pos: start + (cutBefore ? 0 : 1), node };
  };

  /** Every string an expression can give, following constants of this file and the usual class helpers. */
  const strings = (raw, out = { parts: [], open: false }, seen = new Set()) => {
    const node = bare(raw);
    const go = (next) => strings(next, out, seen);
    if (!node || [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NumericLiteral].includes(node.kind)) return out;
    if (ts.isStringLiteralLike(node)) out.parts.push(piece(node));
    else if (ts.isTemplateExpression(node)) { out.parts.push(piece(node.head)); for (const span of node.templateSpans) { go(span.expression); out.parts.push(piece(span.literal)); } }
    else if (ts.isConditionalExpression(node)) { go(node.whenTrue); go(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) { if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) go(node.left); go(node.right); }
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(go);
    else if (ts.isObjectLiteralExpression(node)) for (const p of node.properties) { if (p.name && ts.isStringLiteralLike(p.name)) out.parts.push(piece(p.name)); else if (p.name && ts.isIdentifier(p.name)) out.parts.push({ text: p.name.text, pos: p.name.getStart(file), node: p.name }); else out.open = true; }
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && CLASS_HELPER.test(callee.text)) node.arguments.forEach(go);
      else if (ts.isPropertyAccessExpression(callee) && /^(?:join|filter|trim|concat)$/.test(callee.name.text)) go(callee.expression);
      else out.open = true;
    } else if (ts.isIdentifier(node) && node.text === 'undefined') return out;
    else if (ts.isIdentifier(node) && consts.has(node.text) && !seen.has(node.text)) { seen.add(node.text); go(consts.get(node.text)); }
    else out.open = true;
    return out;
  };

  const visit = (node, parent) => {
    if (ts.isImportDeclaration(node)) {
      const from = node.moduleSpecifier.text;
      const names = node.importClause?.namedBindings;
      if (node.importClause?.name) page.imports.set(node.importClause.name.text, from);
      if (names && ts.isNamedImports(names)) for (const item of names.elements) page.imports.set(item.name.text, from);
      else if (names) page.imports.set(names.name.text, from);
      page.imports.set(from, from);
      return;
    }
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) consts.set(node.name.text, node.initializer);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) page.strings.push(piece(node));
    if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer) && COPY_KEY.test(node.name.getText(file).replace(/["']/g, ''))) page.copy.push(piece(node.initializer));
    let inner = parent;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(file);
      inner = newElement(tag, /^(?:(?:motion|m)\.)?([a-z][a-z\d]*)$/.exec(tag)?.[1] ?? null, node.getStart(file), parent);
      Object.assign(inner, { end: node.getEnd(), node });
      made.set(node, inner);
      page.els.push(inner);
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(file, null);

  /** What an expression between tags puts on the page. */
  const content = (raw, out, mapped = false) => {
    const node = bare(raw);
    if (!node) return;
    if (ts.isJsxText(node)) { if (node.text.trim()) out.push({ text: text.slice(node.pos, node.end), pos: node.pos, node }); }
    else if (made.has(node)) { made.get(node).mapped ||= mapped; out.push(made.get(node)); }
    else if (ts.isJsxFragment(node)) node.children.forEach((child) => content(child, out, mapped));
    else if (ts.isJsxExpression(node)) content(node.expression, out, mapped);
    else if (ts.isStringLiteralLike(node)) out.push(piece(node));
    else if (ts.isNumericLiteral(node)) out.push({ text: node.text, pos: node.getStart(file), node });
    else if (ts.isConditionalExpression(node)) { content(node.whenTrue, out, mapped); content(node.whenFalse, out, mapped); }
    else if (ts.isBinaryExpression(node)) { if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) content(node.left, out, mapped); content(node.right, out, mapped); }
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(?:map|flatMap)$/.test(node.expression.name.text) && node.arguments[0] && (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0]))) returned(ts, node.arguments[0]).forEach((value) => content(value, out, true));
    else if (![ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)) out.push({ unknown: true });
  };

  for (const [node, el] of made) {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    for (const prop of opening.attributes.properties) {
      if (!ts.isJsxAttribute(prop)) { el.spread = true; continue; }
      const name = prop.name.getText(file).toLowerCase().replace(/^classname$/, 'class');
      const value = prop.initializer && ts.isJsxExpression(prop.initializer) ? prop.initializer.expression : prop.initializer;
      if (name === 'style') el.styleNode = value;
      else if (name === 'dangerouslysetinnerhtml') el.kids.push({ unknown: true });
      else el.attrs[name] = value ? { ...strings(value), value } : { parts: [], open: false, bare: true };
    }
    if (ts.isJsxElement(node)) node.children.forEach((child) => content(child, el.kids));
    if (el.styleNode) el.style = styleObject(ts, file, el.styleNode, strings, consts);
  }
  return page;
}

/** What a function gives back: its expression body, or each `return` that is its own. */
function returned(ts, fn) {
  if (!ts.isBlock(fn.body)) return [fn.body];
  const values = [];
  const visit = (node) => {
    if (ts.isReturnStatement(node)) { if (node.expression) values.push(node.expression); }
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return values;
}

/** `style={{ ... }}` as declarations, the same shape a style sheet gives. */
function styleObject(ts, file, raw, strings, consts, out = { decls: [], open: false }) {
  let node = raw;
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
  const go = (next) => styleObject(ts, file, next, strings, consts, out);
  if (ts.isConditionalExpression(node)) { go(node.whenTrue); go(node.whenFalse); }
  else if (ts.isObjectLiteralExpression(node)) {
    for (const p of node.properties) {
      if (ts.isSpreadAssignment(p)) { go(p.expression); continue; }
      if (!p.name || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))) { out.open = true; continue; }
      const prop = p.name.text.replace(/^(?=[A-Z])|(?=[A-Z])/g, '-').toLowerCase();
      const value = ts.isPropertyAssignment(p) ? p.initializer : null;
      const found = value ? strings(value) : { parts: [], open: true };
      const number = value && ts.isNumericLiteral(value) ? value.text : null;
      out.decls.push({ prop, value: number ? `${number}px` : found.parts.map((part) => part.text).join(' '), pos: p.getStart(file), valuePos: value?.getStart(file) ?? p.getStart(file), node: p, open: found.open });
    }
  } else if (ts.isIdentifier(node) && consts.has(node.text) && ts.isObjectLiteralExpression(consts.get(node.text))) go(consts.get(node.text));
  else out.open = true;
  return out;
}

// ---------------------------------------------------------------- classes

/** One class: its text, the utility without variants (`md:hover:w-4` gives `w-4`), and the variants. */
function classesIn(part) {
  return [...part.text.matchAll(/\S+/g)].filter((m) => !m[0].includes('\0')).map((m) => {
    const parts = m[0].includes('[') ? split(m[0], /:/) : m[0].split(':');
    return { text: m[0], pos: part.pos + m.index, node: part.node, name: (parts.at(-1) ?? '').replace(/^!|!$/g, ''), variants: parts.slice(0, -1) };
  });
}

function classesOf(el) {
  el.classes ??= (el.attrs.class?.parts ?? []).flatMap(classesIn);
  return el.classes;
}

function styleOf(el) {
  if (el.style === undefined) {
    const attr = el.attrs.style;
    el.style = attr ? { decls: attr.parts.flatMap((part) => parseCss(part.text)[0].decls.map((d) => ({ ...d, pos: d.pos + part.pos, valuePos: d.valuePos + part.pos }))), open: attr.open } : { decls: [], open: false };
  }
  return el.style;
}

/** Utilities that a picture or a field usually carries. Any other class may be the project's own and set anything. */
const UTILITY = /^-?(?:(?:block|inline(?:-block|-flex)?|flex|grid|hidden|contents|static|fixed|absolute|relative|sticky|visible|invisible|isolate|truncate|antialiased|italic|underline|uppercase|lowercase|capitalize|grayscale|invert|blur|rounded|border|ring|outline|shadow|transition|transform|resize|grow|shrink|group|peer|sr-only)(?:\/[\w-]+)?|(?:object|rounded|border|shadow|ring|outline|opacity|transition|duration|ease|delay|animate|scale|rotate|translate|origin|inset|top|right|bottom|left|start|end|z|m[xytrblse]?|p[xytrblse]?|gap|space|w|h|size|min-w|min-h|max-w|max-h|aspect|bg|from|via|to|text|font|leading|tracking|placeholder|caret|accent|fill|stroke|cursor|select|pointer-events|overflow|resize|flex|grow|shrink|basis|order|self|justify|items|content|col|row|grid-cols|align|whitespace|break|line-clamp|mix-blend|brightness|contrast|saturate|sepia|hue-rotate|drop-shadow|backdrop|blur|grayscale|invert|will-change|float|appearance|decoration|underline-offset|list|indent|hyphens|field-sizing|scroll|snap|touch|divide|columns)-(?:\[.*\]|\(.*\)|[\d./]+(?:\/\d+)?|[a-z\d./-]+(?:\/[\d.]+)?))$/;

const unknownClass = (el, page) => el.spread || el.attrs.class?.open || classesOf(el).some((c) => !page.ctx.tailwind || !UTILITY.test(c.name));

// ---------------------------------------------------------------- rules on declarations (style sheets, <style>, style="", style={{}})

const hidesOutline = (d) => /^outline(?:-style|-width)?$/.test(d.prop) && /^(?:none|0(?:px)?)(?:\s|!|$)/.test(d.value);
const LAYOUT_PROP = /^(?:top|right|bottom|left|(?:min-|max-)?(?:width|height)|(?:margin|padding|inset)(?:-[\w-]+)?)$/;
const PLACEHOLDER = /\b(?:via\.placeholder\.com|placehold\.(?:co|it|jp)|placeholder\.com|placeimg\.com|placekitten\.com|placebear\.com|placebeard\.it|picsum\.photos|lorempixel\.com|loremflickr\.com|dummyimage\.com|fakeimg\.pl|source\.unsplash\.com|unsplash\.it|i\.pravatar\.cc|randomuser\.me)\b/i;
const DATA_DRAWING = /chart|graph|spark|plot|canvas|globe|shader|scene|viz|heatmap|gauge|radar|donut|diagram/i;
const DRAWING = /logo|brand|icon|illustration|glyph|emblem|badge|chart|graph|map|diagram|spark|avatar|mascot|artwork/i;

function colorRule(page, add, d, at) {
  if (/^(?:--|\$)|mask|^content$|^(?:src|filter-id)$/.test(d.prop)) return;
  const colors = [...new Set(rawColors(d.value))];
  if (!colors.length) return;
  page.colors.push(...colors.map((color) => ({ color: color.toLowerCase(), pos: at, node: d.node })));
  if (page.colorTokens < MIN_COLOR_TOKENS || page.isTokenFile) return;
  const dark = /shadow|^filter$/.test(d.prop) && colors.every((color) => { const lab = oklab(color); return lab && lab[3] < 1 && Math.hypot(lab[1], lab[2]) < 0.01 && (lab[0] < 0.05 || lab[0] > 0.98); });
  const close = nearest(page.palette, colors[0], d.prop);
  const names = colors.length > 3 ? `${colors.slice(0, 2).join(', ')} and ${colors.length - 2} more` : list(colors);
  add('raw-color', dark ? 'warning' : 'blocker', at, `${names} ${colors.length > 1 ? 'are raw colours' : 'is a raw colour'}, but this project has ${page.colorTokens} colour tokens.`,
    close ? `Use ${close.text}, which is ${close.same ? 'the same colour' : 'nearly the same colour'}.` : `Use a colour token from ${page.tokenFile}. If none fits, add one there.`, d.node);
}

function transitionRule(page, add, d, at) {
  if (!/^transition(?:-property)?$/.test(d.prop)) return;
  const props = split(d.value, /,/).map((part) => part.split(/\s+/)[0]);
  const layout = props.filter((prop) => LAYOUT_PROP.test(prop));
  if (props.includes('all')) add('layout-transition', 'warning', at, '"transition: all" also animates size and position, which stutters.', 'Name what changes, such as transform, opacity or color.', d.node);
  else if (layout.length) add('layout-transition', 'warning', at, `Animating ${list(layout)} makes the browser lay out the page on every frame, which stutters.`, 'Animate transform or opacity instead.', d.node);
}

const pictureRule = (page, add, text, at, node) => {
  const host = PLACEHOLDER.exec(text)?.[0];
  if (host) add('placeholder-image', 'warning', at, `This picture comes from ${host}, a placeholder service.`, 'Use a picture that belongs to the project, stored with its other files.', node);
};

/** Pixels a grid needs at the least: fixed tracks, the minimum of each minmax(), and the gaps. */
function gridMinimum(value, gap = 0) {
  let count = 0;
  let total = 0;
  const track = (part) => {
    const [, name, inner] = /^([\w-]+)\(([\s\S]*)\)$/.exec(part) ?? [];
    if (name === 'repeat') {
      const [times, ...rest] = split(inner, /,/);
      const inRepeat = split(rest.join(','), /\s/);
      for (let i = 0; i < (Number(times) || 1); i++) inRepeat.forEach(track);
    } else { count++; total += px(name === 'minmax' ? split(inner, /,/)[0] : part) ?? 0; }
  };
  split(value.replace(/\[[^\]]*\]/g, ' '), /\s/).slice(0, 40).forEach(track);
  return total && total + gap * (count - 1);
}

function declarationRules(page, add, d, at) {
  colorRule(page, add, d, at);
  transitionRule(page, add, d, at);
  if (!/^(?:--|\$)/.test(d.prop)) pictureRule(page, add, d.value, at, d.node);
}

const WIDTH_FIX = 'Use width: 100% with a max-width, so it can shrink.';
const names = (sel) => sel.match(/[.#][\w-]+/g) ?? sel.replace(/:{1,2}[\w-]+(?:\([^)]*\))?/g, '').match(/[a-z][\w-]*/g) ?? [];

function sheetRules(page, add, { blocks, offset }) {
  const rules = blocks.filter((block) => !inside(block, NOT_A_RULE));
  const drawn = (block) => /chart|graph|spark|heat|hljs|\.token\b|shiki|prism|\.cm-|\.tok-|xterm/i.test(block.sels.join());
  const elsewhere = (block, prop) => rules.some((other) => other !== block && other.sels.some((sel) => block.sels.includes(sel)) && other.decls.some((d) => prop.test(d.prop)));
  const small = (block, prop) => rules.some((other) => inside(other, RESPONSIVE) && other.sels.some((sel) => block.sels.includes(sel)) && other.decls.some((d) => prop.test(d.prop)));

  for (const block of blocks) {
    if (inside(block, /^@media[^{]*\bprint\b/)) continue;
    const frames = block.at.find((at) => /^@(?:-\w+-)?keyframes/.test(at));
    for (const d of block.decls) {
      const at = offset + d.pos;
      if (d.prop === '@apply') { classRules(page, add, classesIn({ text: d.value, pos: offset + d.valuePos })); continue; }
      if (!drawn(block) && !inside(block, /^@(?:font-face|property)/)) declarationRules(page, add, d, at);
    }
    if (frames) {
      const moved = [...new Set(block.decls.map((d) => d.prop).filter((prop) => LAYOUT_PROP.test(prop)))];
      if (moved.length) add('layout-transition', 'warning', offset + block.decls.find((d) => LAYOUT_PROP.test(d.prop)).pos, `The animation "${frames.replace(/^\S+\s*/, '')}" moves ${list(moved)}, so the browser lays out the page on every frame.`, 'Animate transform or opacity instead.');
    }
  }

  for (const block of rules) {
    const get = (prop) => block.decls.find((d) => d.prop === prop);
    const hidden = block.decls.find(hidesOutline);
    if (hidden) focusRule(page, add, rules, block, hidden, offset);
    if (inside(block, RESPONSIVE)) continue;
    const decoration = /absolute|fixed/.test(get('position')?.value ?? '') && get('pointer-events')?.value === 'none';
    const width = get('width');
    if (width && !decoration && px(width.value) > PHONE && !get('max-width') && !block.sels.some((sel) => /::/.test(sel)) && !elsewhere(block, /^max-width$/) && !small(block, /^(?:width|display)$/)) {
      add('fixed-width', 'warning', offset + width.pos, `A fixed width of ${px(width.value)}px cannot fit a ${PHONE}px phone.`, WIDTH_FIX);
    }
    const grid = get('grid-template-columns') ?? get('grid-template');
    const least = grid ? gridMinimum(grid.value.split('/').at(-1), px((get('column-gap') ?? get('gap'))?.value.split(/\s/).at(-1) ?? '') ?? 0) : 0;
    if (least > SPLIT_SCREEN && !small(block, /^(?:grid-template(?:-columns)?|display)$/)) {
      add('fixed-width', 'warning', offset + grid.pos, `These columns need at least ${Math.round(least)}px, so they do not fit a ${SPLIT_SCREEN}px split screen.`, 'Give the columns smaller minimums, or stack them in a media query.');
    }
  }
}

const CONTROL = /^(?:a|button|input|textarea|select|summary|\*)?(?::[\w-]+)*$|^(?:a|button|input|textarea|select|summary)\b|[.#][\w-]*(?:btn|button|input|link|select|field|toggle|switch|tab)\b/i;

/** `outline: none` is fine when the same thing gets another focus style somewhere in the file. */
function focusRule(page, add, rules, block, hidden, offset) {
  if (page.ctx.globalFocus) return;
  const shows = (other) => other.decls.some((d) => !hidesOutline(d) && !/^(?:--|cursor|z-index|transition)/.test(d.prop) && !(d.prop === '@apply' && !/ring|border|shadow|bg-|outline-(?!none|hidden|0)/.test(d.value)));
  const lost = block.sels.filter((sel) => {
    const last = sel.replace(/:global\(([^)]*)\)/g, '$1').split(/[\s>+~]+/).at(-1);
    if (/:not\(:focus-visible\)|\[tabindex=["']?-1/.test(sel) || !CONTROL.test(last)) return false; // a dialog or a heading gets focus from code, not from Tab
    // The field inside a search box: the box shows the focus.
    if (/^(?:input|textarea)|input|field|search/i.test(last) && (rules.some((other) => other.sels.some((s) => /:focus-within/.test(s)) && shows(other)) || block.decls.some((d) => d.prop === 'border' && /^(?:0|none)/.test(d.value)) || /:focus/.test(sel))) return false;
    if (/:focus/.test(sel) && shows(block)) return false;
    const own = names(sel);
    return !rules.some((other) => shows(other) && other.sels.some((s) => /:focus|focus-within|\[data-focus/.test(s) && !/:not\(:focus-visible\)/.test(s) && names(s).some((name) => own.includes(name))));
  });
  if (lost.length) add('no-focus-style', 'blocker', offset + hidden.pos, `${quote(lost[0])} hides the focus outline and nothing replaces it, so keyboard users cannot see where they are.`, `Remove "outline: ${hidden.value}", or add a visible :focus-visible style for it.`);
}

// ---------------------------------------------------------------- rules on classes

const ONE_OFF_OK = /^(?:grid-cols|grid-rows|auto-cols|auto-rows|aspect|content|transition|duration|delay|ease|animate|z|order|font|origin|will-change|perspective-origin|line-clamp|object|list|supports|data|aria|has|not|group|peer|min|max)$/;
const FLUID = /(?:calc|var|min|max|clamp|env|theme|fit-content|minmax|attr|color-mix)\(|--[\w-]|\d(?:%|fr\b|ch\b|[dsl]?v(?:w|h|min|max|i|b)\b|cq\w+)/;
const LENGTH = /-?(?:\d*\.)?\d+(?:px|rem)\b/g;

/** What is wrong with `w-[347px]`: 'color', 'size', or null when the value is fluid, a hairline or not a length. */
function oneOff(prefix, value) {
  if (ONE_OFF_OK.test(prefix) || /^url\(/.test(value)) return null;
  if (rawColors(value).length) return 'color';
  if (FLUID.test(value)) return null;
  const lengths = value.match(LENGTH) ?? [];
  return lengths.some((length) => Math.abs(px(length)) > (/^(?:ring|outline|border)/.test(prefix) ? 3 : 2)) ? 'size' : null;
}

function classRules(page, add, classes) {
  const { ctx } = page;
  for (const c of classes) {
    const [, prefix, inner] = /^-?([a-z][a-z\d-]*)-\[([^\]]*)\](?:\/.+)?$/.exec(c.name) ?? [];
    const value = inner?.replace(/_/g, ' ');
    if (value !== undefined && ctx.tailwind) {
      const kind = oneOff(prefix, value);
      if (kind === 'color') page.colors.push(...rawColors(value).map((color) => ({ color: color.toLowerCase(), pos: c.pos, node: c.node })));
      if (kind && !page.isPrimitive) {
        const close = kind === 'color' ? nearest(page.palette, rawColors(value)[0], prefix) : null;
        add('arbitrary-value', 'blocker', c.pos, `${quote(c.text)} is a one-off ${kind === 'color' ? 'colour' : 'size'}, outside the project's scale.`,
          close ? `Use ${close.utility ? `${prefix}-${close.utility}` : close.text}, which is ${close.same ? 'the same colour' : 'nearly the same colour'}.` : sizeFix(prefix, value, kind), c.node);
      }
    }
    if (c.name === 'transition-all') add('layout-transition', 'warning', c.pos, '"transition-all" also animates size and position, which stutters.', 'Name what changes, such as transition-colors, transition-transform or transition-opacity.', c.node);
    else if (prefix === 'transition' && value.split(',').some((prop) => LAYOUT_PROP.test(prop.trim()))) add('layout-transition', 'warning', c.pos, `${quote(c.text)} makes the browser lay out the page on every frame, which stutters.`, 'Animate transform or opacity instead.', c.node);
  }
  const free = (c) => !c.variants.some((variant) => /^(?:sm|md|lg|xl|\dxl|min-\[|@)/.test(variant));
  if (!ctx.tailwind) return;
  const wide = classes.find((c) => free(c) && /^w-(?:\[[\d.]+(?:px|rem)\]|\d+)$/.test(c.name) && (px(c.name.slice(3, -1)) ?? Number(c.name.slice(2)) * 4) > PHONE);
  if (wide && !classes.some((c) => /^max-w-|^(?:absolute|fixed|pointer-events-none)$/.test(c.name))) add('fixed-width', 'warning', wide.pos, `${quote(wide.text)} is wider than a ${PHONE}px phone.`, 'Use w-full with a max-w- class, so it can shrink.', wide.node);
  const grid = classes.find((c) => free(c) && /^grid-cols-\[/.test(c.name));
  const gap = classes.find((c) => /^gap(?:-x)?-[\d.]+$/.test(c.name));
  const least = grid ? gridMinimum(grid.name.slice(11, -1).replace(/_/g, ' '), gap ? Number(gap.name.split('-').at(-1)) * 4 : 0) : 0;
  if (least > SPLIT_SCREEN) add('fixed-width', 'warning', grid.pos, `These columns need at least ${Math.round(least)}px, so they do not fit a ${SPLIT_SCREEN}px split screen.`, 'Give the columns smaller minimums, or use the grid only from lg: up.', grid.node);
}

const STEPS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96];

const TEXT_STEPS = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48, '6xl': 60, '7xl': 72, '8xl': 96, '9xl': 128 };
const ROUND_STEPS = { sm: 4, md: 6, lg: 8, xl: 12, '2xl': 16, '3xl': 24 };

function sizeFix(prefix, value, kind) {
  if (kind === 'color') return 'Use a colour from the theme. If none fits, add one to the theme first.';
  const size = px(value);
  if (/^(?:w|min-w)$/.test(prefix) && size > PHONE) return 'Use w-full with a max-w- class, so it can also shrink on a phone.';
  if (size !== null && /^(?:[wh]|size|min-[wh]|max-[wh]|[mp][xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left)$/.test(prefix) && Math.abs(size) <= 384) {
    const step = STEPS.reduce((best, next) => (Math.abs(next * 4 - Math.abs(size)) < Math.abs(best * 4 - Math.abs(size)) ? next : best));
    return `Use the nearest step of the scale: ${prefix}-${step} is ${step * 4}px by default.`;
  }
  const steps = { text: TEXT_STEPS, rounded: ROUND_STEPS }[prefix.replace(/^rounded-.*/, 'rounded')];
  if (size !== null && steps) {
    const [step, is] = Object.entries(steps).reduce((best, next) => (Math.abs(next[1] - size) < Math.abs(best[1] - size) ? next : best));
    return `Use the nearest step of the scale: ${prefix}-${step} is ${is}px by default.`;
  }
  return 'Use the nearest step of the project\'s scale. If the size is really needed often, add it to the theme.';
}

// ---------------------------------------------------------------- rules on elements

const LABELS = ['aria-label', 'aria-labelledby', 'title'];
const COMPONENT_LABELS = [...LABELS, 'label', 'tooltip', 'tip', 'hint', 'text', 'name', 'arialabel', 'accessibilitylabel', 'description', 'content', 'children'];
const labelled = (el) => (el.native ? LABELS : COMPONENT_LABELS).some((name) => has(el.attrs[name]));
const isIcon = (el, page) => /Icon$|^Icon|Spinner|Loader|Chevron|Svg$/.test(el.tag.split('.').at(-1)) || /lucide|phosphor|heroicons|tabler|react-icons|remixicon|iconoir|feather|fortawesome|hugeicons|radix-ui\/icons|icons?(?:\/|$)/i.test(page.imports.get(el.tag.split('.')[0]) ?? '');
const RANK = ['', 'icon', 'unknown', 'text'];

/** What an element says to a screen reader: 'text', only an 'icon', 'unknown' when the code cannot tell, or '' for nothing. */
function says(el, page) {
  if (labelled(el)) return 'text';
  if (el.native === 'svg') return el.kids.some((kid) => kid.native === 'title') ? 'text' : 'icon';
  if (el.native === 'img' || el.tag === 'Image') return el.attrs.alt ? (el.attrs.alt.open ? 'unknown' : has(el.attrs.alt) ? 'text' : 'icon') : el.spread ? 'unknown' : 'icon';
  if (isIcon(el, page)) return 'icon';
  if (/^(?:i|span)$/.test(el.native) && !el.kids.length && classesOf(el).some((c) => /^(?:fa|fas|far|fab|bi|ri|ph|ti|mdi)$|icon/.test(c.name))) return 'icon';
  if (!el.native) return 'unknown';
  return contentOf(el, page);
}

function contentOf(el, page) {
  const kinds = el.kids.map((kid) => (kid.unknown ? 'unknown' : kid.text !== undefined ? 'text' : says(kid, page)));
  return RANK[Math.max(0, ...kinds.map((kind) => RANK.indexOf(kind)))];
}

function* ancestors(el) { for (let up = el.parent; up; up = up.parent) yield up; }

const PRESSABLE = /^(?:[\w.]*(?:Button|Btn|Link|Trigger|Close))$/;

function iconButtonRule(page, add, el) {
  const pressable = el.native ? /^(?:button|a)$/.test(el.native) || /^(?:button|link)$/.test(known(el.attrs.role) ?? '') : PRESSABLE.test(el.tag);
  if (!pressable || el.spread || el.attrs.aschild || labelled(el) || known(el.attrs['aria-hidden']) === 'true' || (el.attrs['aria-hidden']?.bare) || contentOf(el, page) !== 'icon') return;
  const up = [...ancestors(el)].slice(0, 3);
  if (up.some((parent) => (parent.attrs.aschild || /tooltip|tip$|hint/i.test(parent.tag)) && labelled(parent))) return;
  const what = el.native === 'a' || /Link$/.test(el.tag) ? 'link' : 'button';
  add('icon-button-name', 'blocker', el.pos, `This ${what} holds only an icon, so a screen reader cannot say what it does.`, 'Add an aria-label that names the action, such as aria-label="Close".', el.node);
}

const OUTLINE_OFF = /^outline-(?:none|hidden|0)$/;
const focusable = (el) => /^(?:button|input|textarea|select|summary)$/.test(el.native) || (el.native === 'a' && el.attrs.href) || /^\d/.test(known(el.attrs.tabindex) ?? '') || Boolean(el.attrs.contenteditable);

function focusClassRule(page, add, el) {
  if (page.ctx.globalFocus || !focusable(el)) return;
  const classes = classesOf(el);
  const off = classes.find((c) => OUTLINE_OFF.test(c.name)) ?? (styleOf(el).decls.some(hidesOutline) ? styleOf(el).decls.find(hidesOutline) : null);
  if (!off || el.attrs.class?.open || known(el.attrs.tabindex) === '-1' || el.attrs['aria-hidden']) return;
  const shows = (c) => !OUTLINE_OFF.test(c.name) && c.variants.some((variant) => /focus|highlighted|^data-\[active/.test(variant));
  if (classes.some(shows) || classes.some((c) => !page.ctx.tailwind || !UTILITY.test(c.name))) return;
  if ([...ancestors(el)].some((up) => classesOf(up).some((c) => c.variants.some((variant) => /focus/.test(variant))) || up.attrs.class?.open)) return;
  if (classes.some((c) => /^peer/.test(c.name)) && /peer-focus/.test(page.text)) return;
  add('no-focus-style', 'blocker', off.pos, `This ${el.native} hides the focus outline and nothing replaces it, so keyboard users cannot see where they are.`, `Remove the outline reset, or add a visible style such as focus-visible:ring-2.`, el.node);
}

const SIZED_CLASS = /^(?:h|size|aspect|max-h)-/;

function imageRules(page, add, el) {
  if (el.native !== 'img' || el.spread) return;
  const { attrs } = el;
  const hiddenPicture = classesOf(el).some((c) => c.name === 'hidden' && !c.variants.length) || attrs.hidden || styleOf(el).decls.some((d) => d.prop === 'display' && d.value === 'none');
  if (!attrs.alt && !attrs['aria-hidden'] && !/^(?:presentation|none)$/.test(known(attrs.role) ?? '')) add('img-alt', 'blocker', el.pos, 'This image has no alt text, so a screen reader reads out its file name.', 'Add alt text that says what the picture shows, or alt="" when it is decoration.', el.node);
  if (attrs.width || attrs.height || hiddenPicture || styleOf(el).open || styleOf(el).decls.some((d) => /^(?:height|aspect-ratio|max-height)$/.test(d.prop))) return;
  if (classesOf(el).some((c) => SIZED_CLASS.test(c.name))) return;
  const parent = el.parent;
  if (parent && (classesOf(parent).some((c) => /^(?:size|aspect)-|^h-(?!auto|full|fit|screen)/.test(c.name)) || styleOf(parent).decls.some((d) => /^(?:height|aspect-ratio)$/.test(d.prop)))) return;
  if ([...ancestors(el)].some((up) => classesOf(up).some((c) => c.variants.some((variant) => /\bimg\b|^\*/.test(variant))))) return;
  if (page.sizesImage(el)) return;
  if (!page.seesAllStyles) {
    // A rule elsewhere, such as `.card img`, can size it when anything around it has a class of the project, or when it is the whole component.
    const around = [...ancestors(el)];
    if (!around.some((up) => up.native) || [el, ...around].some((up) => unknownClass(up, page) || !up.native && up.attrs.class)) return;
  }
  add('unsized-img', 'blocker', el.pos, 'This image has no size, so the page jumps when it loads.', 'Add width and height, or a class that sets its aspect ratio.', el.node);
}

const BRAND = /google|github|gitlab|apple|twitter|facebook|instagram|linkedin|discord|slack|microsoft|whatsapp|telegram|youtube|tiktok|stripe|figma|notion|openai|anthropic|vercel|spotify|paypal|visa|mastercard/i;

function svgRule(page, add, el) {
  if (el.native !== 'svg' || !page.isComponent) return;
  const text = page.text.slice(el.pos, el.end);
  const lines = text.split('\n').length;
  if (lines <= 10 && text.length <= 600) return;
  if ([page.name, ...page.namesAround(el)].some((name) => DRAWING.test(name)) || /\.map\(|=\{(?!["'\d{])[^}]*\}.*[\s\S]*<\/|<(?:text|foreignObject|animate|motion\.)/.test(text) && hasLiveShape(page, el)) return;
  const box = (known(el.attrs.viewbox) ?? '').split(/[\s,]+/).map(Number);
  const size = box.length === 4 ? Math.max(box[2], box[3]) : Math.max(Number(known(el.attrs.width)), Number(known(el.attrs.height)));
  const isIconSize = size > 0 && size <= 64 && !/<(?:symbol|pattern)\b/.test(text);
  const around = page.text.slice(Math.max(0, (el.parent?.pos ?? el.pos) - 200), Math.min(page.text.length, (el.parent?.end ?? el.end) + 100));
  if (!isIconSize || BRAND.test(around.replace(/\s+/g, ' ')) || new Set(rawColors(text.replace(/["']/g, ' '))).size > 1) return;
  const { icons } = page.ctx;
  add('inline-svg', icons ? 'blocker' : 'warning', el.pos, `This icon is ${lines > 10 ? `${lines} lines` : `${text.length} characters`} of SVG written by hand.`, icons ? `Import the icon from ${icons}, which this project already uses.` : 'Use an icon library, or move the drawing to its own file.', el.node);
}

/** A drawing with a shape that comes from code: a chart, a gauge, an animation. */
const hasLiveShape = (page, el) => /\.map\(|<(?:text|foreignObject|animate|motion\.)|\b(?:d|points|cx|cy|r|x|y|x1|x2|y1|y2|width|height|transform)=\{(?!["'`\d])/.test(page.text.slice(el.pos, el.end).replace(/^<svg[^>]*>/, ''));

// ---------------------------------------------------------------- copy

const BANNED = /\b(?:unleash(?:es|ed|ing)?|revolutioni[sz](?:e|es|ed|ing)|supercharg(?:e|es|ed|ing)|elevate your|seamless(?:ly)?|cutting[- ]edge|game[- ]chang(?:er|ers|ing)|next[- ]gen|unlock the (?:full )?power|effortlessly|(?:john|jane) doe|lorem ipsum)\b|(?<![@/.\w-])acme\b(?![-./]\w)/i;
const COPY_KEY = /^(?:title|heading|headline|subheading|subtitle|label|description|desc|tagline|text|body|copy|caption|quote|placeholder|alt|cta|name|author|customer|company|testimonial|message|summary)$/i;
const COPY_ATTR = ['title', 'label', 'placeholder', 'alt', 'aria-label', 'heading', 'headline', 'subtitle', 'description', 'tagline', 'caption'];
const CODE_TAG = /^(?:code|pre|kbd|samp|script|style|template)$/;

function copyRule(page, add, { text, pos, node }) {
  const m = BANNED.exec(text);
  if (!m) return;
  const from = Math.max(0, m.index - 24);
  const sample = /doe$/i.test(m[0]) || /acme|lorem/i.test(m[0]);
  add('banned-copy', 'blocker', pos + m.index, sample ? `${quote(m[0])} is placeholder text that visitors would see.` : `${quote(m[0])} is a stock marketing phrase, in ${quote(text.slice(from, m.index + 40))}.`,
    sample ? 'Use a believable name or sentence for this product.' : 'Say the specific thing the product does.', node);
}

// ---------------------------------------------------------------- a grid of icon cards

const CARD_PART = /Card|Content|Header|Reveal|Stagger|Item|Wrapper|Fade|Motion/;

function cardParts(el, page, out = []) {
  for (const kid of el.kids) {
    if (kid.unknown) out.push('text');
    else if (kid.text !== undefined) out.push(/^\s*\p{Extended_Pictographic}/u.test(kid.text) ? 'icon' : 'text');
    else if (kid.native === 'svg' || (!kid.native && (isIcon(kid, page) || /\.icon$|^Icon$/i.test(kid.tag)))) out.push('icon');
    else if (/^h[2-6]$/.test(kid.native) || /Title$|Heading$/.test(kid.tag)) out.push('heading');
    else if (kid.native === 'p' || /Description$/.test(kid.tag)) out.push('text');
    else if (/^(?:div|span|article|li|section|header)$/.test(kid.native) || CARD_PART.test(kid.tag)) cardParts(kid, page, out);
    else out.push('other');
  }
  return out;
}

function cardGridRule(page, add, el) {
  const three = classesOf(el).some((c) => /^grid-cols-(?:3|\[repeat\(3,.*)$/.test(c.name) || page.threeColumns.has(c.name)) || styleOf(el).decls.some((d) => d.prop === 'grid-template-columns' && /^repeat\(\s*3\s*,/.test(d.value));
  const cards = el.kids.filter((kid) => kid.tag !== undefined);
  if (!three || cards.length !== el.kids.length || !(cards.length > 2 || (cards.length === 1 && cards[0].mapped))) return;
  const isCard = (card) => {
    const props = Object.keys(card.attrs).filter((name) => !/^(?:key|class|delay|index|style)$/.test(name));
    if (!card.native && !card.kids.length) return props.length === 3 && props.includes('icon') && props.some((name) => /title|heading|name/.test(name)) && props.some((name) => /desc|text|body|copy/.test(name));
    return cardParts(card, page).join() === 'icon,heading,text';
  };
  if (cards.every(isCard)) add('icon-card-grid', 'warning', el.pos, 'Three columns of icon, heading and one paragraph is the layout every generated page has.', 'Give one point more room, show the product itself, or use a plain list.', el.node);
}

// ---------------------------------------------------------------- motion

const CALM = /prefers-reduced-motion|useReducedMotion|reducedMotion|motion-reduce:|motion-safe:/;
const STATUS_MOTION = /spin|load|progress|skeleton|shimmer|pulse|blink|caret|cursor|wait/i;

function motionRules(page, add) {
  if (page.ctx.globalReducedMotion || CALM.test(page.text)) return;
  const fix = 'Turn it off inside @media (prefers-reduced-motion: reduce).';
  const forever = (at, node) => add('motion-no-reduce', 'warning', at, 'This animation never stops, also for people who asked for less motion.', fix, node);
  let entrance = null;
  for (const { blocks, offset } of page.sheets) {
    const still = new Set(); // keyframes that only fade or recolour
    const moving = new Set();
    for (const block of blocks) {
      const name = /^@(?:-\w+-)?keyframes\s+(\S+)/.exec(block.at.find((at) => /keyframes/.test(at)) ?? '')?.[1];
      if (name && block.decls.length) (block.decls.some((d) => /transform|translate|scale|rotate|background-position|offset/.test(d.prop) || LAYOUT_PROP.test(d.prop)) ? moving : still).add(name);
    }
    for (const block of blocks) for (const d of block.decls) {
      if (!/^animation(?:-name|-iteration-count|-timeline)?$/.test(d.prop)) continue;
      const used = d.value.split(/[\s,]+/);
      if (STATUS_MOTION.test(`${d.value} ${block.sels.join()}`)) continue;
      if (/\binfinite\b/.test(d.value)) { if (!used.some((name) => still.has(name) && !moving.has(name))) forever(offset + d.pos); }
      else if (used.some((name) => moving.has(name)) || d.prop === 'animation-timeline') entrance ??= { pos: offset + d.pos };
    }
  }
  for (const part of page.strings) for (const c of classesIn(part)) if (/^animate-(?:bounce|ping|marquee|\[.*infinite.*\])$/.test(c.name)) forever(c.pos, c.node);
  if (page.ts) {
    const endless = /\brepeat:\s*(?:Infinity|-1)\b/g;
    for (const m of page.text.matchAll(endless)) forever(m.index, page.nodeAt?.(m.index));
    const el = page.els.find((item) => /^(?:motion|m)\./.test(item.tag) && (item.attrs.initial || item.attrs.whileinview) && /\b(?:x|y|scale|rotate)\s*:/.test(page.text.slice(item.pos, item.end).split('>')[0]));
    if (el) entrance ??= { pos: el.pos, node: el.node };
  }
  const attr = page.els.find((el) => el.attrs['data-aos']);
  if (attr) entrance ??= { pos: attr.pos, node: attr.node };
  if (entrance && page.isNew) add('motion-no-reduce', 'warning', entrance.pos, 'Things on this page move in, also for people who asked for less motion.', fix, entrance.node);
}

// ---------------------------------------------------------------- loading, empty and error states

const SIGN = {
  loading: { name: /load|pending|fetching|validating|skeleton|spinner|shimmer|busy|ready|^status$|phase|suspense|hydrat|issuccess/i, text: /loading|please wait|fetching/i },
  empty: { name: /empty|blank|nothing|no(?:results?|data|items?|matches)|notfound|isnone/i, text: /\bno (?:\w+)|nothing|empty|not found|none yet|\byet\b/i },
  error: { name: /err(?:or)?s?$|error|fail|retry|^status$|unavailable|problem/i, text: /went wrong|failed|could ?n[o'’]t|unable|try again|error/i },
};
const PICK_LIST = /^(?:option|\w*(?:Item|Option|SelectItem|MenuItem))$/;

function stateRule(page, add) {
  const { ts, file } = page;
  const walkAll = (node, fn) => { fn(node); ts.forEachChild(node, (child) => walkAll(child, fn)); };
  const nameOf = (fn) => fn.name?.text ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText(file) : ts.isCallExpression(fn.parent) && ts.isVariableDeclaration(fn.parent.parent) ? fn.parent.parent.name.getText(file) : '');
  walkAll(file, (node) => {
    if (ts.isFunctionLike(node) && node.body && /^[A-Z]/.test(nameOf(node))) checkStates(page, add, node, nameOf(node), walkAll);
  });
}

const calleeName = (ts, call) => (ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '');

function checkStates(page, add, fn, component, walkAll) {
  const { ts, file } = page;
  const data = new Set(); // names that hold the loaded rows
  const whole = new Set(); // a query object with its status inside
  let suspends = false;
  const bind = (name, call) => {
    if (ts.isIdentifier(name)) { data.add(name.text); if (call) whole.add(name.text); return; }
    if (!ts.isObjectBindingPattern(name)) return;
    for (const item of name.elements) {
      if (item.dotDotDotToken) whole.add(item.name.getText(file));
      else if ((item.propertyName ?? item.name).getText(file) === 'data') walkAll(item.name, (n) => { if (ts.isIdentifier(n)) data.add(n.text); });
    }
  };

  const setters = new Map();
  const local = new Map();
  walkAll(fn, (node) => {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    if (ts.isArrayBindingPattern(node.name) && /^use(?:State|Reducer)$/.test(ts.isCallExpression(node.initializer) ? calleeName(ts, node.initializer) : '')) {
      const [value, setter] = node.name.elements.map((item) => (ts.isBindingElement(item) ? item.name.getText(file) : ''));
      if (setter) setters.set(setter, value);
    } else if (ts.isIdentifier(node.name)) local.set(node.name.text, node.initializer);
  });
  walkAll(fn, (node) => { if (ts.isFunctionDeclaration(node) && node.name) local.set(node.name.text, node); });

  walkAll(fn, (node) => {
    if (!ts.isCallExpression(node)) return;
    const name = calleeName(ts, node);
    const holder = ts.isVariableDeclaration(node.parent) ? node.parent.name : null;
    if (/^use(?:Query|InfiniteQuery|SWR|SWRInfinite|SWRImmutable)$/.test(name) && holder) bind(holder, true);
    else if (name === 'use' && ts.isIdentifier(node.expression) && holder && node.arguments[0] && /fetch|promise|get|load/i.test(node.arguments[0].getText(file))) { suspends = true; bind(holder, false); }
    else if (/^use(?:Layout)?Effect$/.test(name) && node.arguments[0]) {
      const reached = [node.arguments[0]];
      for (let i = 0; i < reached.length && i < 6; i++) walkAll(reached[i], (n) => { if (ts.isIdentifier(n) && local.has(n.text) && !reached.includes(local.get(n.text))) reached.push(local.get(n.text)); });
      if (!reached.some((body) => { let hit = false; walkAll(body, (n) => { if (ts.isCallExpression(n) && (n.expression.getText(file) === 'fetch' || /^(?:axios|ky)\b/.test(n.expression.getText(file)))) hit = true; }); return hit; })) return;
      for (const body of reached) walkAll(body, (n) => { if (ts.isIdentifier(n) && setters.has(n.text) && ts.isCallExpression(n.parent) && !/load|err|status|pending|busy/i.test(n.text)) data.add(setters.get(n.text)); }); // setRows(d), or .then(setRows)
    }
  });
  if (!data.size) return;

  const mentions = (node, names) => { let hit = false; walkAll(node, (n) => { if (ts.isIdentifier(n) && names.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) hit = true; }); return hit; };
  for (let round = 0; round < 4; round++) for (const [name, value] of local) if (!data.has(name) && !ts.isFunctionLike(value) && mentions(value, data)) data.add(name);

  let spot = null;
  walkAll(fn, (node) => {
    if (spot || !ts.isCallExpression(node) || !/^(?:map|flatMap)$/.test(calleeName(ts, node)) || !ts.isPropertyAccessExpression(node.expression) || !mentions(node.expression.expression, data)) return;
    const row = node.arguments[0];
    if (!row || !ts.isFunctionLike(row)) return;
    const made = returned(ts, row).map((value) => { let v = value; while (ts.isParenthesizedExpression(v)) v = v.expression; return ts.isJsxElement(v) ? v.openingElement : ts.isJsxSelfClosingElement(v) ? v : null; }).filter(Boolean);
    if (made.length && !made.some((tag) => PICK_LIST.test(tag.tagName.getText(file)))) spot = node;
  });
  if (!spot) return;

  const found = statesShown(page, fn, { data, whole, mentions, walkAll });
  if (suspends || page.boundary('loading') || page.ctx.suspense) found.loading = true;
  if (suspends || page.boundary('error') || page.ctx.errorBoundary) found.error = true;
  const missing = Object.keys(SIGN).filter((state) => !found[state]);
  if (!missing.length) return;
  const shows = { loading: 'a skeleton or a short line while it loads', empty: 'a line that says there is nothing yet and what to do', error: 'a message with a way to try again when it fails' };
  add('missing-state', 'blocker', spot.getStart(file), `${component} loads its own data but has no ${list(missing, 'or')} state.`, `Show ${list(missing.map((state) => shows[state]))}.`, spot);
}

/** Looks for any sign that a state is handled. One sign is enough: this must not cry wolf. */
function statesShown(page, fn, { data, whole, mentions, walkAll }) {
  const { ts, file } = page;
  const found = { loading: false, empty: false, error: false };
  const all = () => Object.assign(found, { loading: true, empty: true, error: true });
  const isTest = (node) => {
    const up = node.parent;
    return (ts.isIfStatement(up) && up.expression === node) || (ts.isConditionalExpression(up) && up.condition === node) || (ts.isBinaryExpression(up) && /^(?:&&|\|\||\?\?)$/.test(up.operatorToken.getText(file)) && up.left === node) || (ts.isPrefixUnaryExpression(up) && up.operator === ts.SyntaxKind.ExclamationToken);
  };
  const quietCatch = (body) => { let loud = false; walkAll(body, (n) => { if (ts.isCallExpression(n) && !/^console\./.test(n.expression.getText(file))) loud = true; }); return !loud; };
  walkAll(fn, (node) => {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const up = node.parent;
      const declares = (ts.isBindingElement(up) && (up.name === node || up.propertyName === node)) || (ts.isVariableDeclaration(up) && up.name === node) || (ts.isParameter(up) && up.name === node) || (ts.isPropertyAssignment(up) && up.name === node) || ts.isTypeReferenceNode(up);
      const thrown = node.text === 'Error' && (ts.isNewExpression(up) || ts.isBinaryExpression(up));
      const logged = ts.isPropertyAccessExpression(up) && up.expression.getText(file) === 'console';
      const setter = ts.isCallExpression(up) && up.expression === node && /^set[A-Z]/.test(node.text);
      if (declares || thrown || logged || setter) return;
      for (const state of Object.keys(SIGN)) if (SIGN[state].name.test(node.text)) found[state] = true;
      if (whole.has(node.text) && ((ts.isJsxExpression(up) && ts.isJsxAttribute(up.parent)) || ts.isJsxSpreadAttribute(up) || ts.isSpreadAssignment(up) || (ts.isCallExpression(up) && up.arguments.includes(node)))) all();
    } else if (ts.isJsxText(node) || (ts.isStringLiteralLike(node) && (ts.isJsxAttribute(node.parent) || ts.isJsxExpression(node.parent) || ts.isConditionalExpression(node.parent) || ts.isBinaryExpression(node.parent)))) {
      for (const state of Object.keys(SIGN)) if (SIGN[state].text.test(node.text)) found[state] = true;
    } else if (ts.isCatchClause(node)) { if (!quietCatch(node.block)) found.error = true; }
    else if (ts.isCallExpression(node) && calleeName(ts, node) === 'catch' && node.arguments[0] && !quietCatch(node.arguments[0])) found.error = true;
    if (ts.isPropertyAccessExpression(node) && /^(?:length|size|count|total)$/.test(node.name.text)) {
      for (let up = node; up && up !== fn; up = up.parent) if (isTest(up)) { found.empty = true; break; }
    }
    if (ts.isExpression(node) && isTest(node) && mentions(node, data) && !/\.(?:length|size)\b/.test(node.getText(file))) found.loading = true;
  });
  return found;
}

// ---------------------------------------------------------------- one file

const NOT_A_PAGE = /^@react-email\/|^react-email|^@react-pdf\/|^next\/og$|^@vercel\/og$|^satori|^react-native|^remotion$|^@remotion\/|^ink$/;

function ownerOf(ts, node) {
  for (let up = node; up; up = up.parent) {
    const name = (ts.isFunctionLike(up) || ts.isClassLike(up) || ts.isVariableDeclaration(up)) && up.name && ts.isIdentifier(up.name) ? up.name.text : '';
    if (/^[A-Z]/.test(name)) return name;
  }
  return undefined;
}

function lineFinder(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (pos) => {
    let low = 0;
    for (let high = starts.length - 1; low < high;) { const mid = (low + high + 1) >> 1; if (starts[mid] <= pos) low = mid; else high = mid - 1; }
    return [low, pos - starts[low]];
  };
}

function readPage(path, text, ts) {
  const ext = /\.(\w+)$/.exec(path)?.[1].toLowerCase();
  if (/^(?:[jt]sx|js)$/.test(ext)) {
    if (!ts || (ext === 'js' && !/<[A-Za-z>]/.test(text))) return null;
    const page = readJsx(ts, path, text);
    return ext === 'js' && !page.els.length ? null : page;
  }
  if (/^s?css$/.test(ext)) return { els: [], strings: [], copy: [], imports: new Map(), sheets: [{ blocks: parseCss(text, ext === 'scss'), offset: 0 }] };
  return readMarkup(text, ext);
}

const digests = new WeakMap();
/** What elements need from a style sheet: the selectors that set a height, and the classes that make three columns. */
function digest(blocks) {
  if (!digests.has(blocks)) {
    const using = (test) => blocks.filter((block) => block.decls.some(test)).flatMap((block) => block.sels);
    digests.set(blocks, {
      sizing: using((d) => /^(?:height|aspect-ratio|max-height|block-size|inset)$/.test(d.prop) && d.value !== 'auto'),
      threeColumns: using((d) => d.prop === 'grid-template-columns' && /^(?:repeat\(\s*3\s*,|1fr 1fr 1fr$)/.test(d.value)).map((sel) => /\.([\w-]+)$/.exec(sel)?.[1]).filter(Boolean),
    });
  }
  return digests.get(blocks);
}

/** Everything wrong in one file. Each finding keeps the text of its line, so old problems can be told from new ones. */
function lintText(path, text, ctx, isNew) {
  const page = text.length > MAX_FILE ? null : readPage(path, text, ctx.ts);
  if (!page || [...page.imports.values()].some((from) => NOT_A_PAGE.test(from)) || /(?:^|\/)e?mails?\//i.test(path)) return { findings: [], colors: [] };
  const lines = text.split('\n');
  const find = lineFinder(text);
  const findings = [];
  const seen = new Set();
  const add = (ruleId, severity, pos, message, fix, node) => {
    const [line, column] = find(pos);
    if (/design-check-ignore/.test(lines[line]) || /design-check-ignore/.test(lines[line - 1] ?? '')) return;
    const id = `${ruleId}:${pos}`; // a constant used by five elements is one problem
    if (seen.has(id)) return;
    seen.add(id);
    const owner = page.ts && node ? ownerOf(page.ts, node) : /^[A-Z]\w*(?=\.(?:vue|svelte|astro)$)/.exec(basename(path))?.[0];
    findings.push({ pos, key: `${ruleId}\n${lines[line].trim()}`, violation: { ruleId, severity, message, fix, sourceLoc: `${path}:${line + 1}:${column + 1}`, ...(owner ? { ownerComponent: owner } : {}) } });
  };
  const sheetsInPage = [...page.sheets.map((sheet) => sheet.blocks), ...ctx.sheetsNear(path)];
  Object.assign(page, {
    path, text, ctx, isNew, name: basename(path).replace(/\.\w+$/, ''), colors: [],
    isComponent: !/\.(?:html|s?css)$/i.test(path),
    isPrimitive: /(?:^|\/)components\/ui\//.test(path),
    isTokenFile: page.sheets.length === 1 && !page.els.length && isTokenSheet(path, page.sheets[0].blocks),
    // A page that carries all its styles leaves no doubt about where a size could come from.
    seesAllStyles: /\.html$/i.test(path) && !page.els.some((el) => el.native === 'script' && /tailwind/.test(known(el.attrs.src) ?? '')) && page.els.filter((el) => el.native === 'link' && /stylesheet/.test(known(el.attrs.rel) ?? '') && !/fonts\.googleapis/.test(known(el.attrs.href) ?? '')).every((el) => ctx.changedStyles.has(basename((known(el.attrs.href) ?? '?').split('?')[0]))),
    sizesImage: (el) => {
      const own = new Set([el, ...ancestors(el)].flatMap((up) => [...classesOf(up).map((c) => `.${c.name}`), up.attrs.id ? `#${known(up.attrs.id)}` : '']));
      const fits = (sel) => names(sel.replace(/\bimg\b/g, '')).every((name) => !/^[.#]/.test(name) || own.has(name));
      const rules = sheetsInPage.flatMap((blocks) => digest(blocks).sizing);
      return [...rules.filter((sel) => { const last = sel.split(/[\s>+~]+/).at(-1); return /^img\b/.test(last) || classesOf(el).some((c) => last.includes(`.${c.name}`)) || (el.attrs.id && last.includes(`#${known(el.attrs.id)}`)); }), ...ctx.imageRules].some(fits);
    },
    ...ctx.colorsFor(path, page),
    threeColumns: new Set(sheetsInPage.flatMap((blocks) => digest(blocks).threeColumns)),
    namesAround: (el) => {
      const found = [known(el.attrs.class), known(el.attrs['aria-label']), known(el.attrs.id)].filter(Boolean);
      for (let up = el.node; page.ts && up; up = up.parent) if (up.name && page.ts.isIdentifier(up.name)) found.push(up.name.text);
      return found;
    },
    boundary: (kind) => ctx.stateFiles.some((file) => new RegExp(`(?:^|/)(?:global-)?${kind}\\.[jt]sx?$`).test(file) && path.startsWith(file.slice(0, file.lastIndexOf('/') + 1))),
  });

  for (const sheet of page.sheets) sheetRules(page, add, sheet);
  for (const part of page.strings) {
    classRules(page, add, classesIn(part));
    pictureRule(page, add, part.text, part.pos, part.node);
  }
  for (const part of page.copy) copyRule(page, add, part);
  for (const el of page.els) elementRules(page, add, el);
  motionRules(page, add);
  if (page.ts) stateRule(page, add);
  return { findings: findings.sort((a, b) => a.pos - b.pos), colors: page.colors };
}

/** A file that mostly defines tokens is where raw colours belong. */
function isTokenSheet(path, blocks) {
  const decls = blocks.filter((block) => !inside(block, NOT_A_RULE)).flatMap((block) => block.decls).filter((d) => d.prop[0] !== '@');
  return /token|palette|theme|variables/i.test(basename(path)) || (decls.length > 0 && decls.filter((d) => /^(?:--|\$)/.test(d.prop)).length > decls.length / 2);
}

function elementRules(page, add, el) {
  const drawn = DATA_DRAWING.test(page.name) || page.namesAround(el).some((name) => DATA_DRAWING.test(name));
  const code = [el, ...ancestors(el)].some((up) => CODE_TAG.test(up.native)); // highlighted code and terminal output have their own colours
  for (const d of styleOf(el).decls) if (!(drawn || code) || !rawColors(d.value).length) declarationRules(page, add, d, d.pos);
  if (el.native && !drawn) for (const prop of ['fill', 'stroke']) {
    const attr = el.attrs[prop];
    if (attr && !isPicture(page, el)) for (const part of attr.parts) colorRule(page, add, { prop, value: part.text, node: el.node }, part.pos);
  }
  imageRules(page, add, el);
  iconButtonRule(page, add, el);
  focusClassRule(page, add, el);
  svgRule(page, add, el);
  cardGridRule(page, add, el);
  if (code) return;
  for (const kid of el.kids) if (kid.text !== undefined) copyRule(page, add, kid);
  for (const name of COPY_ATTR) for (const part of el.attrs[name]?.parts ?? []) copyRule(page, add, { node: el.node, ...part });
}

/** A logo or an illustration keeps its own colours: it is named so, or it uses three or more. */
function isPicture(page, el) {
  const svg = [el, ...ancestors(el)].find((up) => up.native === 'svg');
  if (!svg) return true;
  svg.picture ??= [page.name, ...page.namesAround(svg)].some((name) => DRAWING.test(name)) || new Set(rawColors(page.text.slice(svg.pos, svg.end).replace(/["']/g, ' '))).size > 2;
  return svg.picture;
}

// ---------------------------------------------------------------- what a change added

/**
 * Problems this change added. `before` is null for a new file.
 * @param {{ files: { path: string, before: string | null, after: string }[], system: ReturnType<typeof readDesignSystem> }} input
 * @returns {Promise<UIViolation[]>}
 */
export async function lintDesign({ files, system }) {
  const changed = files.map((file) => ({ path: slash(file.path), before: file.before, after: file.after ?? '' }));
  const ctx = await contextOf(changed, system);
  const safe = (path, text, isNew) => { try { return lintText(path, text, ctx, isNew); } catch { return { findings: [], colors: [] }; } };

  const count = (findings) => { const counts = new Map(); for (const { key } of findings) counts.set(key, (counts.get(key) ?? 0) + 1); return counts; };
  const gone = new Map(); // problems that left one file: the same line in another file was moved there, not written
  const fresh = [];
  const newColors = [];
  for (const { path, before, after } of changed) {
    const old = before === null ? { findings: [], colors: [] } : safe(path, before, false);
    const now = safe(path, after, before === null);
    const left = count(old.findings);
    const inHouse = new Map();
    for (const { violation } of old.findings) inHouse.set(violation.ruleId, (inHouse.get(violation.ruleId) ?? 0) + 1);
    const nowCount = count(now.findings);
    for (const [key, n] of left) if (n > (nowCount.get(key) ?? 0)) gone.set(key, (gone.get(key) ?? 0) + n - (nowCount.get(key) ?? 0));
    for (const found of now.findings) {
      const n = left.get(found.key) ?? 0;
      if (n) { left.set(found.key, n - 1); continue; }
      if ((inHouse.get(found.violation.ruleId) ?? 0) >= 3) found.violation.severity = 'warning';
      fresh.push(found);
    }
    const oldColors = new Set(old.colors.map((item) => item.color));
    newColors.push(...now.colors.filter((item) => !oldColors.has(item.color)).map((item) => ({ ...item, path, after })));
  }
  const violations = fresh.filter(({ key }) => { const n = gone.get(key) ?? 0; if (n) gone.set(key, n - 1); return !n; }).map((found) => found.violation);

  const different = new Set(newColors.map((item) => item.color));
  if (!ctx.colorTokens && different.size > 8) {
    const { path, after, pos } = newColors[0];
    const [line, column] = lineFinder(after)(pos);
    violations.push({ ruleId: 'no-tokens', severity: 'warning', message: `This change writes ${different.size} different raw colours and the project has no colour tokens.`, fix: 'Name the colours once as custom properties, such as --surface-1 and --text-1, and use those names.', sourceLoc: `${path}:${line + 1}:${column + 1}` });
  }
  return violations;
}

/** A page that loads no style sheet of the project cannot use its tokens. */
const linksStyles = (path, page) => !/\.html$/i.test(path) || page.els.some((el) => {
  const from = el.native === 'link' && /stylesheet/.test(known(el.attrs.rel) ?? '') ? el.attrs.href : el.native === 'script' && known(el.attrs.type) === 'module' ? el.attrs.src : null;
  return from && !/^(?:https?:)?\/\//.test(known(from) ?? '');
});

/** What the rules need to know about the project: the reader's answer plus the styles this change brings. */
async function contextOf(changed, system) {
  const sheets = changed.filter((file) => /\.s?css$/i.test(file.path) && file.after.length <= MAX_FILE).map((file) => ({ file: file.path, blocks: parseCss(file.after, /\.scss$/i.test(file.path)) }));
  const own = { globalFocus: Boolean(system.globalFocus), globalReducedMotion: Boolean(system.globalReducedMotion), imageRules: [...(system.imageRules ?? [])] };
  for (const { blocks } of sheets) readGlobals(own, blocks);
  const values = [...sheets.flatMap(({ file, blocks }) => tokensIn(blocks, file)), ...(system.tokens ?? [])];
  const tokens = finishTokens(values);
  const homes = system.homes ?? [];
  const colorsOf = new Map();
  const all = changed.map((file) => file.after).join('\n');
  return {
    ...own,
    ts: changed.some((file) => /\.(?:[jt]sx|js)$/i.test(file.path)) ? await loadTypeScript() : null,
    tailwind: Boolean(system.tailwind),
    icons: system.icons ?? null,
    colorTokens: tokens.filter((token) => token.kind === 'color').length,
    colorsFor: (path, page) => {
      const own = page.els.length ? page.sheets.flatMap(({ blocks }) => tokensIn(blocks, path)) : [];
      const reach = linksStyles(path, page) ? values.filter((token) => reaches(token.file, path, homes)) : [];
      const key = own.length ? path : `${reach.length} ${homeOf(path, homes)}`;
      if (!colorsOf.has(key)) {
        const tokens = finishTokens([...own, ...reach]);
        const colors = tokens.filter((token) => token.kind === 'color');
        const counts = new Map();
        for (const { file } of colors) counts.set(file, (counts.get(file) ?? 0) + 1);
        colorsOf.set(key, { palette: paletteOf(tokens), colorTokens: colors.length, tokenFile: [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] });
      }
      return colorsOf.get(key);
    },
    stateFiles: [...(system.stateFiles ?? []), ...changed.map((file) => file.path)],
    sheetsNear: (path) => sheets.filter(({ file }) => reaches(file, path, homes)).map(({ blocks }) => blocks),
    changedStyles: new Set(sheets.map((sheet) => basename(sheet.file))),
    suspense: /<Suspense\b/.test(all),
    errorBoundary: /ErrorBoundary/.test(all),
  };
}

// ---------------------------------------------------------------- command

async function main(args) {
  const dir = args.find((arg) => !arg.startsWith('--')) ?? 'src';
  const root = process.cwd();
  const start = resolve(root, dir);
  let isDir = false;
  try { isDir = statSync(start).isDirectory(); } catch { /* not there */ }
  if (!isDir) { console.error(`There is no folder "${dir}" here.`); process.exitCode = 2; return; }
  const files = walk(start, Infinity).map((file) => slash(relative(root, join(start, file)))).filter(isUiFile).map((path) => ({ path, before: null, after: readFileSync(join(root, path), 'utf8') }));
  const found = await lintDesign({ files, system: readDesignSystem(root) });
  const blockers = found.filter((item) => item.severity === 'blocker');
  const warnings = found.filter((item) => item.severity === 'warning');
  process.exitCode = blockers.length ? 1 : 0;
  if (args.includes('--json')) { console.log(JSON.stringify([...blockers, ...warnings], null, 2)); return; }
  const line = (item) => `${item.sourceLoc?.replace(/:\d+$/, '')}  ${item.message}  Fix: ${item.fix}`;
  for (const item of blockers) console.log(line(item));
  if (warnings.length) console.log(`${blockers.length ? '\n' : ''}Warnings, which do not stop the build:`);
  for (const item of warnings) console.log(line(item));
  if (files.some((file) => /\.[jt]sx$/i.test(file.path)) && !cachedTs) console.error('TypeScript is not installed, so only styles and HTML were checked.');
  console.log(`${found.length ? '\n' : ''}Design lint: ${files.length} files, ${blockers.length} to fix, ${warnings.length} warnings.`);
}

// Bundled into SkimpCode, this module's address is the bundle's own, so the name has to match too.
if (import.meta.url?.endsWith('/design-lint.mjs') && process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) await main(process.argv.slice(2));
