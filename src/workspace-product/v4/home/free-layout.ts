/**
 * Free-form widget placement for Home. Every widget owns a rectangle of cells on a fine grid and
 * two widgets never overlap. Cells are measured by pitch: the space between widgets is inside the
 * cells, so a w-cell widget is `w * pitch - gap` pixels wide and the grid can be this fine without
 * a gap per track. Pure: the geometry only, so the grid component and saved layout share it.
 */
import type { WidgetSize } from './draggable-widget-grid';

export const GRID_COLUMNS = 48;
/** Cells per cell of the 12-column grid that layouts were saved in before, and that Morf still uses. */
export const FINER = 4;
/** Smallest a widget can be, about 100 by 80 pixels: room for one compact reading. */
export const MIN_W = 4;
export const MIN_H = 6;

export interface Box {
  readonly col: number;
  readonly row: number;
  readonly w: number;
  readonly h: number;
}

export interface Placed extends Box {
  readonly id: string;
}

export type ResizeEdge = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

/** Move the grabbed edges in whole cells, holding the opposite edges fixed. */
export function resizeFromEdge(box: Box, edge: ResizeEdge, dx: number, dy: number): Box {
  let left = box.col;
  let top = box.row;
  let right = box.col + box.w;
  let bottom = box.row + box.h;
  if (edge.includes('w')) left = Math.max(0, Math.min(right - MIN_W, left + dx));
  if (edge.includes('e')) right = Math.min(GRID_COLUMNS, Math.max(left + MIN_W, right + dx));
  if (edge.includes('n')) top = Math.max(0, Math.min(bottom - MIN_H, top + dy));
  if (edge.includes('s')) bottom = Math.max(top + MIN_H, bottom + dy);
  return { col: left, row: top, w: right - left, h: bottom - top };
}

/** The named sizes, as cells. */
export const PRESETS: { readonly [K in WidgetSize]: { readonly w: number; readonly h: number } } = {
  sm: { w: 12, h: 16 },
  wide: { w: 24, h: 16 },
  tall: { w: 12, h: 32 },
  lg: { w: 24, h: 32 },
  xl: { w: 48, h: 32 },
};

/** Below this a widget shows its compact tile instead of its content. */
export const TINY_W = 12;
export const TINY_H = 12;

export function isTiny(w: number, h: number): boolean {
  return w < TINY_W || h < TINY_H;
}

/** A narrow card on a large display can be roomier than a wide one on a small one. `column` and `row` are pitches. */
export function needsPreview(w: number, h: number, column: number, row: number, gap: number): boolean {
  if (column <= 0 || row <= 0) return isTiny(w, h);
  const width = w * column - gap;
  const height = h * row - gap;
  return width < 228 || height < 148;
}

/** Choose rows and columns by usable space, independently of the saved preset. */
export function contentSize(w: number, h: number, column: number, row: number, gap: number): WidgetSize {
  if (column <= 0 || row <= 0) return sizeFor(w, h);
  const width = w * column - gap;
  const height = h * row - gap;
  if (width >= 840 && height >= 380) return 'xl';
  if (width >= 480) return height >= 300 ? 'lg' : 'wide';
  return height >= 280 ? 'tall' : 'sm';
}

/** Preset label for the resize control. */
export function sizeFor(w: number, h: number): WidgetSize {
  if (w >= 36 && h >= 28) return 'xl';
  if (w >= 24 && h >= 24) return 'lg';
  if (w >= 24) return 'wide';
  if (h >= 24) return 'tall';
  return 'sm';
}

export const overlaps = (a: Box, b: Box): boolean => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;

export const inBounds = (b: Box, columns = GRID_COLUMNS): boolean => b.col >= 0 && b.row >= 0 && b.w >= MIN_W && b.h >= MIN_H && b.col + b.w <= columns;

/** Whether `box` fits: inside the grid and clear of every widget except `ignore`. */
export function canPlace(items: readonly Placed[], box: Box, ignore: string | null = null, columns = GRID_COLUMNS): boolean {
  return inBounds(box, columns) && !items.some((p) => p.id !== ignore && overlaps(p, box));
}

/** The first free spot for a w×h widget, reading left to right then down. Always exists: the grid grows downward. */
export function firstFit(items: readonly Placed[], w: number, h: number, columns = GRID_COLUMNS): Box {
  const width = Math.min(Math.max(w, MIN_W), columns);
  const height = Math.max(h, MIN_H);
  const bottom = items.reduce((n, p) => Math.max(n, p.row + p.h), 0);
  for (let row = 0; row <= bottom; row++) {
    for (let col = 0; col + width <= columns; col++) {
      const box = { col, row, w: width, h: height };
      if (canPlace(items, box, null, columns)) return box;
    }
  }
  return { col: 0, row: bottom, w: width, h: height };
}

/** Stacks boxes in the given order: each one rises until it meets a box already placed above it. */
export function pack<T extends Box>(ordered: readonly T[]): T[] {
  const placed: T[] = [];
  for (const b of ordered) {
    const row = placed.reduce((n, p) => (p.col < b.col + b.w && b.col < p.col + p.w ? Math.max(n, p.row + p.h) : n), 0);
    placed.push(row === b.row ? b : { ...b, row });
  }
  return placed;
}

const byRow = (a: Box, b: Box): number => a.row - b.row || a.col - b.col;

/** Closes empty rows: every widget rises as far as it can. Keeps the caller's order. */
export function compact<T extends Placed>(items: readonly T[]): T[] {
  const packed = new Map(pack([...items].sort(byRow)).map((p) => [p.id, p]));
  return items.map((p) => packed.get(p.id)!);
}

/** An edge this close to a neighbour's edge, in cells, lines up with it. */
export const SNAP = 1;

/** `value` moved onto the nearest of `lines` within reach. */
export function snapTo(value: number, lines: readonly number[]): number {
  return lines.reduce((best, line) => {
    const d = Math.abs(line - value);
    return d <= SNAP && (best === value || d < Math.abs(best - value)) ? line : best;
  }, value);
}

/**
 * Where everything goes when widget `id` is dragged to `col`, `row`. Nothing is refused: neighbours make room. Passing
 * the middle of a widget in the same row trades places with it; anywhere else the dragged widget slots in above or below
 * whatever it passed, and the board closes up. Call it with the layout from before the drag, so moving back undoes it.
 */
export function moveInLayout<T extends Placed>(items: readonly T[], id: string, col: number, row: number): T[] {
  const me = items.find((p) => p.id === id);
  if (!me) return [...items];
  const others = items.filter((p) => p.id !== id);
  const lines = others.flatMap((p) => [p.col, p.col + p.w]);
  const clampCol = (c: number) => Math.min(Math.max(c, 0), GRID_COLUMNS - me.w);
  const asked = clampCol(Math.round(col));
  const left = snapTo(asked, [0, GRID_COLUMNS - me.w, ...lines]);
  const target = { ...me, col: clampCol(left !== asked ? left : snapTo(asked + me.w, lines) - me.w), row: Math.max(0, Math.round(row)) };

  // Beside: widgets in the dragged one's own row that it still overlaps vertically trade places or hold their ground.
  const sharedRows = (a: Box, b: Box) => Math.min(a.row + a.h, b.row + b.h) - Math.max(a.row, b.row);
  const mate = (p: Box) => sharedRows(p, me) > 0 && sharedRows(p, target) * 2 > Math.min(p.h, me.h);
  const shifted = new Map<string, T>();
  if (target.col > me.col) {
    for (const p of others) {
      if (p.col < me.col + me.w || !mate(p) || p.col >= target.col + me.w) continue;
      if (target.col + me.w > p.col + p.w / 2) shifted.set(p.id, { ...p, col: p.col - me.w });
    }
    target.col = Math.max(target.col, ...[...shifted.values()].map((p) => p.col + p.w));
    for (const p of others) if (!shifted.has(p.id) && p.col >= me.col + me.w && mate(p)) target.col = Math.min(target.col, p.col - me.w);
  } else if (target.col < me.col) {
    for (const p of others) {
      if (p.col + p.w > me.col || !mate(p) || p.col + p.w <= target.col) continue;
      if (target.col < p.col + p.w / 2) shifted.set(p.id, { ...p, col: p.col + me.w });
    }
    target.col = Math.min(target.col, ...[...shifted.values()].map((p) => p.col - me.w));
    for (const p of others) if (!shifted.has(p.id) && p.col + p.w <= me.col && mate(p)) target.col = Math.max(target.col, p.col + p.w);
  }

  // Above or below: a widget it started under stays above until the dragged top passes its middle, and the reverse.
  const middle = (p: Box) => p.row + p.h / 2;
  const order = others.map((p) => shifted.get(p.id) ?? p).sort(byRow);
  const at = order.findIndex((p) => p.col < target.col + me.w && target.col < p.col + p.w
    && !(middle(p) < middle(me) ? middle(p) <= target.row : middle(p) < target.row + me.h));
  order.splice(at < 0 ? order.length : at, 0, target);
  const packed = new Map(pack(order).map((p) => [p.id, p]));
  return items.map((p) => packed.get(p.id)!);
}

/** Places widgets that have no position yet, in order, after the ones that do. */
export function autoPlace<T extends { id: string; w: number; h: number; col?: number; row?: number }>(entries: readonly T[], columns = GRID_COLUMNS): Array<T & Placed> {
  const placed: Array<T & Placed> = [];
  for (const e of entries) {
    if (typeof e.col === 'number' && typeof e.row === 'number') {
      const box = { col: e.col, row: e.row, w: e.w, h: e.h };
      if (canPlace(placed, box, null, columns)) placed.push({ ...e, ...box } as T & Placed);
    }
  }
  for (const e of entries) {
    if (placed.some((p) => p.id === e.id)) continue;
    placed.push({ ...e, ...firstFit(placed, e.w, e.h, columns) } as T & Placed);
  }
  // Keep the caller's order.
  return entries.map((e) => placed.find((p) => p.id === e.id)!);
}

/**
 * Zero-gravity bounded desktop placement (Desktop Mode).
 * Every widget stays at the exact (col, row) you dropped it on your screen — no upward gravity,
 * no scrolling off the bottom of the desktop. If a dropped box overlaps a neighbour, finds the
 * nearest non-overlapping cell inside [0..GRID_COLUMNS, 0..maxRows] without moving other widgets.
 */
export function firstFitInBounds(items: readonly Placed[], w: number, h: number, maxRows: number, columns = GRID_COLUMNS): Box {
  const rowsLimit = Math.max(MIN_H, Math.floor(maxRows));
  const width = Math.min(Math.max(w, MIN_W), columns);
  const height = Math.min(Math.max(h, MIN_H), rowsLimit);
  for (let tryH = height; tryH >= MIN_H; tryH -= 2) {
    for (let row = 0; row + tryH <= rowsLimit; row++) {
      for (let col = 0; col + width <= columns; col++) {
        const box = { col, row, w: width, h: tryH };
        if (canPlace(items, box, null, columns)) return box;
      }
    }
  }
  return { col: 0, row: Math.max(0, rowsLimit - MIN_H), w: width, h: Math.min(height, rowsLimit) };
}

export function moveFreeInBounds<T extends Placed>(
  items: readonly T[],
  id: string,
  col: number,
  row: number,
  maxRows: number,
  columns = GRID_COLUMNS,
): T[] {
  const me = items.find((p) => p.id === id);
  if (!me) return [...items];
  const rowsLimit = Math.max(me.h, Math.floor(maxRows));
  const others = items.filter((p) => p.id !== id);
  const colLines = [0, columns - me.w, ...others.flatMap((p) => [p.col, p.col + p.w])];
  const rowLines = [0, rowsLimit - me.h, ...others.flatMap((p) => [p.row, p.row + p.h])];
  const clampCol = (c: number) => Math.min(Math.max(c, 0), Math.max(0, columns - me.w));
  const clampRow = (r: number) => Math.min(Math.max(r, 0), Math.max(0, rowsLimit - me.h));

  const askedCol = clampCol(Math.round(col));
  const snappedColL = snapTo(askedCol, colLines);
  const targetCol = clampCol(snappedColL !== askedCol ? snappedColL : snapTo(askedCol + me.w, colLines) - me.w);

  const askedRow = clampRow(Math.round(row));
  const snappedRowT = snapTo(askedRow, rowLines);
  const targetRow = clampRow(snappedRowT !== askedRow ? snappedRowT : snapTo(askedRow + me.h, rowLines) - me.h);

  const direct: Box = { col: targetCol, row: targetRow, w: me.w, h: me.h };
  if (!others.some((o) => overlaps(o, direct))) {
    return items.map((p) => (p.id === id ? { ...p, col: direct.col, row: direct.row } : p));
  }

  // Find the nearest non-overlapping cell inside the visible desktop bounds so neighbours stay put.
  let best: { col: number; row: number; dist: number } | null = null;
  const maxC = Math.max(0, columns - me.w);
  const maxR = Math.max(0, rowsLimit - me.h);
  for (let r = 0; r <= maxR; r++) {
    for (let c = 0; c <= maxC; c++) {
      const dist = (c - targetCol) ** 2 + (r - targetRow) ** 2;
      if (best && dist >= best.dist) continue;
      if (!others.some((o) => overlaps(o, { col: c, row: r, w: me.w, h: me.h }))) {
        best = { col: c, row: r, dist };
      }
    }
  }
  if (!best) return [...items];
  return items.map((p) => (p.id === id ? { ...p, col: best!.col, row: best!.row } : p));
}

export function resizeFreeInBounds<T extends Placed>(
  items: readonly T[],
  id: string,
  box: Box,
  maxRows: number,
  columns = GRID_COLUMNS,
): T[] {
  const me = items.find((p) => p.id === id);
  if (!me) return [...items];
  const rowsLimit = Math.max(MIN_H, Math.floor(maxRows));
  const w = Math.max(MIN_W, Math.min(Math.round(box.w), columns));
  const h = Math.max(MIN_H, Math.min(Math.round(box.h), rowsLimit));
  const col = Math.max(0, Math.min(Math.round(box.col), columns - w));
  const row = Math.max(0, Math.min(Math.round(box.row), rowsLimit - h));
  const next: Box = { col, row, w, h };
  const others = items.filter((p) => p.id !== id);
  if (others.some((o) => overlaps(o, next))) return [...items];
  return items.map((p) => (p.id === id ? { ...p, ...next } : p));
}

/** Keeps every widget inside the visible desktop height without applying upward gravity. */
export function clampLayoutToBounds<T extends Placed>(items: readonly T[], maxRows: number, columns = GRID_COLUMNS): T[] {
  const rowsLimit = Math.max(MIN_H, Math.floor(maxRows));
  const placed: T[] = [];
  for (const item of items) {
    const w = Math.max(MIN_W, Math.min(item.w, columns));
    const h = Math.max(MIN_H, Math.min(item.h, rowsLimit));
    const col = Math.max(0, Math.min(item.col, columns - w));
    const row = Math.max(0, Math.min(item.row, rowsLimit - h));
    const box = { col, row, w, h };
    if (!placed.some((o) => overlaps(o, box))) {
      placed.push({ ...item, ...box });
    } else {
      const fit = firstFitInBounds(placed, w, h, rowsLimit, columns);
      placed.push({ ...item, ...fit });
    }
  }
  return placed;
}
