/**
 * Free-form widget placement for Home. Every widget owns a rectangle of cells on a fixed grid and
 * stays where the owner put it until displaced by a resize: gaps are allowed and two widgets
 * never overlap. Pure: the geometry only, so the grid component and saved layout share it.
 */
import type { WidgetSize } from '../components/ui/draggable-widget-grid';

export const GRID_COLUMNS = 12;
/** Smallest a widget can be: two cells wide, two cells (one column-unit) tall. */
export const MIN_W = 2;
export const MIN_H = 2;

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

/** The named sizes, as cells. A cell is half as tall as it is wide, so `sm` is 3 columns by 2 units. */
export const PRESETS: { readonly [K in WidgetSize]: { readonly w: number; readonly h: number } } = {
  sm: { w: 3, h: 4 },
  wide: { w: 6, h: 4 },
  tall: { w: 3, h: 8 },
  lg: { w: 6, h: 8 },
  xl: { w: 12, h: 8 },
};

/** Below this a widget shows its compact tile instead of its content. */
export const TINY_W = 3;
export const TINY_H = 3;

export function isTiny(w: number, h: number): boolean {
  return w < TINY_W || h < TINY_H;
}

/** Which layout of a widget's content fits a rectangle. */
export function sizeFor(w: number, h: number): WidgetSize {
  if (w >= 9 && h >= 7) return 'xl';
  if (w >= 6 && h >= 6) return 'lg';
  if (w >= 6) return 'wide';
  if (h >= 6) return 'tall';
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

/** Largest w×h, no bigger than asked and no smaller than the minimum, that fits at the widget's own corner. */
export function fitResize(items: readonly Placed[], id: string, want: { w: number; h: number }, columns = GRID_COLUMNS): Box | null {
  const me = items.find((p) => p.id === id);
  if (!me) return null;
  let w = Math.min(Math.max(want.w, MIN_W), columns - me.col);
  let h = Math.max(want.h, MIN_H);
  // Give up height first: the grid grows downward, width is the scarce thing.
  while (h >= MIN_H) {
    for (let ww = w; ww >= MIN_W; ww--) {
      const box = { col: me.col, row: me.row, w: ww, h };
      if (canPlace(items, box, id, columns)) return box;
    }
    h--;
  }
  return null;
}

/** Cells a pointer position lands on, for a grid whose cells are `cellW` by `cellH` with `gap` between. */
export function cellAt(x: number, y: number, cellW: number, cellH: number, gap: number): { col: number; row: number } {
  return { col: Math.round(x / (cellW + gap)), row: Math.round(y / (cellH + gap)) };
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
