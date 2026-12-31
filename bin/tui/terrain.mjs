/**
 * The start screen's map: your project seen from the air.
 *
 * Every top-level folder is a hill, as big as its share of the files. Contour lines are drawn with braille dots,
 * eight to a character, so they stay fine at any size. `drawTerrain` is a pure function of its arguments.
 * The chat shows the same map, and there the folder an agent is working in glows.
 */
import { bg, blendHex, BOLD, cleanText, fg, hit, NO_BOLD, RESET, truncateAnsi, visibleWidth } from './themes.mjs';

const MAX_HILLS = 8;
const LEVELS = 6; // contour lines for each unit of height
const STEP = 4; // heights are worked out every 4 dots and filled in between
const FADE_CELLS = 10; // lines get fainter this close to the message box
const TONES = 4;
const GROUNDS = 32; // shades of the ground, from the page color to a lit slope
const BRIGHTEST = 0.34;
const WARMTHS = 6; // steps from the ground's own color to the orange of a folder being worked in
const HORIZON_ROWS = 6;

/** Where hills go: which side of the message box, how far into that margin, and how far down the screen. */
const PLACES = [
  ['right', 0.5, 0.27],
  ['left', 0.52, 0.66],
  ['left', 0.46, 0.2],
  ['right', 0.48, 0.74],
  ['middle', 0.33, 0.1],
  ['middle', 0.68, 0.92],
  ['left', 0.4, 0.92],
  ['right', 0.42, 0.95],
];

/** Under a chat hills stand low, so that words coming down from the top reach them last. */
export const CHAT_PLACES = [
  ['middle', 0.74, 0.74],
  ['middle', 0.25, 0.8],
  ['middle', 0.5, 0.9],
  ['middle', 0.91, 0.93],
  ['middle', 0.08, 0.92],
];

/** In the side panel. */
export const PANEL_PLACES = [
  ['middle', 0.62, 0.34],
  ['middle', 0.32, 0.62],
  ['middle', 0.68, 0.88],
];

const DOT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

/** The project's top-level folders, biggest first. Hidden folders and loose files are left out. `keep` names ones that must be in. */
export function projectHills(files, modifiedFiles = [], { max = MAX_HILLS, keep = [] } = {}) {
  const hills = new Map();
  const hillOf = (path) => {
    const slash = path.indexOf('/');
    if (slash < 1 || path[0] === '.') return null;
    const name = path.slice(0, slash);
    if (!hills.has(name)) hills.set(name, { name, files: 0, changed: 0 });
    return hills.get(name);
  };
  for (const file of files || []) {
    const hill = hillOf(file);
    if (hill) hill.files += 1;
  }
  for (const { path } of modifiedFiles || []) {
    const hill = hillOf(path);
    if (hill) hill.changed += 1;
  }
  const bySize = (a, b) => b.files - a.files || a.name.localeCompare(b.name);
  // Where the work is happening is always on the map, however small the folder.
  const rank = (hill) => (keep.includes(hill.name) ? 2 : hill.changed ? 1 : 0);
  return [...hills.values()].sort((a, b) => rank(b) - rank(a) || bySize(a, b)).slice(0, max).sort(bySize);
}

/** Where on the map a step is working: the first top-level folder its path or command names, and the file. Else null. */
export function placeOf(target, files) {
  for (const [, folder, rest] of String(target || '').matchAll(/(?:^|[\s"'`=(,:])(?:\.\/)?([^\s"'`=(,:/]+)\/([^\s"'`=(),:;]*)/g)) {
    if (folder !== '.' && (files || []).some((file) => file.startsWith(`${folder}/`))) return { folder, file: rest.split('/').filter(Boolean).at(-1) || '' };
  }
  return null;
}

/**
 * `keepOut` is the message box and what is around it, in characters: `{ left, right, top, bottom }`.
 * `clock` moves the ground slowly, `rise` (0 to 1) lifts the hills, `pointer` (`{ x, y, power }`) adds one under the mouse.
 * `heat` (`{ folder: 0 to 1 }`) makes hills glow, and `working` (`{ folder, file }`) puts the file's name on one.
 * `horizon` is for a map under words: the ground comes out of the dark below that row, and goes back into it at the bottom.
 * `places` and `scale` lay out the hills.
 * Returns `span(row, from, to)`, which draws part of a row.
 */
export function drawTerrain({ cols, rows, hills = [], clock = 0, rise = 1, pointer = null, keepOut = null, heat = {}, working = null, horizon = null, places = PLACES, scale = 1, theme }) {
  const dotsX = cols * 2;
  const dotsY = rows * 4;
  const box = keepOut || { left: cols / 2, right: cols / 2, top: rows / 2, bottom: rows / 2 };
  const t = clock / 1000;

  const biggest = Math.max(1, ...hills.map((h) => h.files));
  const peaks = hills.map((hill, i) => {
    const [side, across, down] = places[i % places.length];
    const x = side === 'left' ? box.left * across : side === 'right' ? cols - (cols - box.right) * across : cols * across;
    const size = Math.sqrt(hill.files / biggest);
    return { hill, x, y: rows * down, height: (0.8 + 1.5 * size) * scale * rise, radius: (15 + 15 * size) * scale, heat: heat[hill.name] || 0 };
  });
  const bumps = peaks.map((p) => ({ x: p.x * 2, y: p.y * 4, height: p.height, reach: 2 * p.radius ** 2 }));
  if (pointer?.power > 0) bumps.push({ x: pointer.x * 2, y: pointer.y * 4, height: 1.1 * pointer.power, reach: 2 * 13 ** 2 });

  const heightAt = (x, y) => {
    let h =
      0.55 * Math.sin(x * 0.019 + t * 0.09 + 1.3 * Math.sin(y * 0.016 + t * 0.06)) +
      0.4 * Math.sin(y * 0.03 - t * 0.07 + 1.1 * Math.sin(x * 0.012 - t * 0.04));
    for (const b of bumps) {
      const far = ((x - b.x) ** 2 + (y - b.y) ** 2) / b.reach;
      if (far < 6) h += b.height * Math.exp(-far);
    }
    return h * LEVELS + 64; // never negative, so `| 0` rounds down
  };

  const gridW = Math.ceil(dotsX / STEP) + 2;
  const gridH = Math.ceil(dotsY / STEP) + 2;
  const grid = new Float32Array(gridW * gridH);
  for (let gy = 0; gy < gridH; gy += 1) for (let gx = 0; gx < gridW; gx += 1) grid[gy * gridW + gx] = heightAt(gx * STEP, gy * STEP);

  const stride = dotsX + 1;
  const level = new Uint8Array(stride * (dotsY + 1));
  for (let y = 0; y <= dotsY; y += 1) {
    const gy = (y / STEP) | 0;
    const fy = y / STEP - gy;
    for (let x = 0; x <= dotsX; x += 1) {
      const gx = (x / STEP) | 0;
      const fx = x / STEP - gx;
      const at = gy * gridW + gx;
      const top = grid[at] + (grid[at + 1] - grid[at]) * fx;
      const low = grid[at + gridW] + (grid[at + gridW + 1] - grid[at + gridW]) * fx;
      level[y * stride + x] = top + (low - top) * fy;
    }
  }

  const base = bg(theme.bg);
  // Every fourth line is heavier, as on a printed map.
  const inks = [0.3, 0.62].map((strength) =>
    Array.from({ length: TONES }, (_, i) => fg(blendHex(theme.bg, theme.primary, (strength * (i + 1)) / TONES))),
  );
  /** 0 at the message box, 1 from `FADE_CELLS` away. */
  const clearance = (col, row) => {
    if (horizon !== null) return Math.max(0, Math.min(1, (row - horizon + 1) / HORIZON_ROWS, (rows - row) / 4)) * 0.85;
    const dx = Math.max(box.left - col, col - box.right, 0);
    const dy = Math.max(box.top - row, row - box.bottom, 0) * 2;
    return Math.min(1, Math.hypot(dx, dy) / FADE_CELLS);
  };
  const toneAt = (col, row) => Math.min(TONES - 1, Math.floor(clearance(col, row) * TONES));

  // Light falls from the top left: slopes that face it are bright, the far side of a hill is in shadow.
  const hot = peaks.filter((p) => p.heat > 0.02);
  const grounds = Array.from({ length: hot.length ? WARMTHS + 1 : 1 }, (_, w) => {
    const color = blendHex(theme.primary, theme.warning, w / WARMTHS);
    return Array.from({ length: GROUNDS }, (__, i) => bg(blendHex(theme.bg, color, (BRIGHTEST * i) / (GROUNDS - 1))));
  });
  const warmthAt = (col, row) => {
    let warmth = 0;
    for (const p of hot) warmth += p.heat * Math.exp(-(((col - p.x) * 2) ** 2 + ((row - p.y) * 4) ** 2) / (2.4 * p.radius ** 2));
    return Math.min(1, warmth);
  };
  const groundAt = (col, row) => {
    const at = row * gridW + (col >> 1);
    const near = col % 2 ? 0.75 : 0.25;
    const [a, b, c, d] = [grid[at], grid[at + 1], grid[at + gridW], grid[at + gridW + 1]];
    const height = ((a + c) * (1 - near) + (b + d) * near) / 2 - 64;
    const slope = (b - a + d - c + c - a + d - b) / 2;
    const warmth = hot.length ? warmthAt(col, row) : 0;
    const lit = (0.05 * height) / LEVELS + 0.02 + 0.11 * slope + 0.3 * warmth;
    const share = Math.max(0, Math.min(1, lit / BRIGHTEST)) * Math.max(0, clearance(col, row) - 0.15);
    return grounds[Math.round(warmth * (grounds.length - 1))][Math.round(share * (GROUNDS - 1))];
  };

  const cells = (row, from, to) => {
    let out = '';
    let ink = '';
    let ground = '';
    for (let col = from; col < to; col += 1) {
      const under = groundAt(col, row);
      if (under !== ground) out += under;
      ground = under;
      let dots = 0;
      let heavy = false;
      for (let dy = 0; dy < 4; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const at = (row * 4 + dy) * stride + col * 2 + dx;
          const here = level[at];
          const right = level[at + 1];
          const below = level[at + stride];
          if (here === right && here === below) continue;
          dots |= DOT[dy][dx];
          if (Math.max(here, right, below) % 4 === 0) heavy = true;
        }
      }
      if (!dots) {
        out += ' ';
        continue;
      }
      const next = inks[heavy ? 1 : 0][toneAt(col, row)];
      if (next !== ink) out += next;
      ink = next;
      out += String.fromCharCode(0x2800 + dots);
    }
    return `${out}${base}`;
  };

  const labels = rise < 0.6 ? [] : peaks.map(({ hill, x, y }) => {
    const here = working?.folder === hill.name;
    const mark = here ? `${fg(theme.warning)}●` : hill.changed ? `${fg(theme.warning)}▲` : `${fg(theme.primary)}△`;
    const count = here ? `${fg(theme.warning)}${truncateAnsi(cleanText(working.file || ''), 20)}` : hill.changed ? `${fg(theme.warning)}${hill.changed} changed` : `${fg(theme.textMuted)}${hill.files}`;
    const name = cleanText(hill.name).slice(0, 18);
    const text = truncateAnsi(` ${mark} ${fg(theme.logoBright)}${BOLD}${name}${NO_BOLD} ${count} `, cols);
    const width = visibleWidth(text);
    const from = Math.max(0, Math.min(cols - width, Math.round(x - width / 2)));
    return { row: Math.max(0, Math.min(rows - 1, Math.round(y))), from, to: from + width, text: hit(`folder:${encodeURIComponent(hill.name)}`, text) };
  });

  const span = (row, from, to) => {
    let out = base;
    let col = from;
    for (const label of labels.filter((l) => l.row === row && l.from >= from && l.to <= to).sort((a, b) => a.from - b.from)) {
      if (label.from < col) continue; // two names in one place: the bigger folder wins its row
      out += `${cells(row, col, label.from)}${label.text}`;
      col = label.to;
    }
    return `${out}${cells(row, col, to)}${RESET}`;
  };
  return { span };
}
