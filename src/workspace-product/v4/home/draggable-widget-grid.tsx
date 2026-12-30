/**
 * Draggable Widget Grid
 *
 * A grid of widgets that can be rearranged by dragging. The layout is a
 * sequence plus a size per widget; an exact tiler turns the sequence into a
 * gap-free rectangle at any column count, and Motion animates every change.
 *
 * - Mouse and pen drag immediately. Touch uses a long press, so the page can
 *   still be scrolled.
 * - Keyboard: focus a widget, hold Alt and use the arrow keys.
 * - Styling is plain CSS on the desktop tokens (draggable-widget-grid.css),
 *   so it follows the light and dark themes.
 *
 * Ported from a Tailwind/shadcn original: the layout and drag logic are
 * unchanged; classes moved to the stylesheet, and `items` is kept in sync
 * after mount so a parent can add, remove or resize widgets.
 */

import {
  memo,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ReactNode,
} from 'react';
import { MotionConfig, motion, useDragControls, useSpring } from 'motion/react';

import './draggable-widget-grid.css';

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** Column × row span: `sm` 1×1, `wide` 2×1, `tall` 1×2, `lg` 2×2, `xl` 4×2 (clamped to the column count). */
export type WidgetSize = 'sm' | 'wide' | 'tall' | 'lg' | 'xl';

export interface WidgetItem {
  /** Stable, unique id. */
  id: string;
  size: WidgetSize;
  /** Accessible name for the widget. */
  label?: string;
}

export interface DraggableWidgetGridProps<T extends WidgetItem = WidgetItem> {
  /** The arrangement. The grid reorders it while dragging and follows later changes from the parent. */
  items?: T[];
  /** Called with the new order after a drop or a keyboard move. */
  onChange?: (items: T[]) => void;
  /** Renders a widget's content. `size` is the span it actually got. */
  renderItem?: (item: T, size: WidgetSize) => ReactNode;
  /** Enables dragging and keyboard moves. */
  editable?: boolean;
  /** Upper bound for the number of columns. */
  maxColumns?: number;
  /** Target cell width in px; the column count is derived from it. */
  cellSize?: number;
  /** Row height in px or function of column unit width. */
  rowHeight?: number | ((unit: number) => number);
  /** Gap between widgets in px. */
  gap?: number;
  /** Corner radius of a widget in px. */
  radius?: number;
  /** Keep an even column count (2 or 4), for boards built from 2-wide widgets so no column is left empty. */
  evenColumns?: boolean;
  className?: string;
}

const SPANS: { [K in WidgetSize]: { col: number; row: number } } = {
  sm: { col: 1, row: 1 },
  wide: { col: 2, row: 1 },
  tall: { col: 1, row: 2 },
  lg: { col: 2, row: 2 },
  xl: { col: 4, row: 2 },
};

export const SIZE_LABELS: { [K in WidgetSize]: string } = {
  sm: 'Small',
  wide: 'Wide',
  tall: 'Tall',
  lg: 'Large',
  xl: 'Extra large',
};

const DEFAULT_ITEMS: WidgetItem[] = [
  { id: 'widget-1', size: 'wide' },
  { id: 'widget-2', size: 'sm' },
  { id: 'widget-3', size: 'sm' },
  { id: 'widget-4', size: 'sm' },
  { id: 'widget-5', size: 'wide' },
  { id: 'widget-6', size: 'sm' },
  { id: 'widget-7', size: 'sm' },
  { id: 'widget-8', size: 'wide' },
  { id: 'widget-9', size: 'sm' },
];

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function sizeOf(w: number, h: number): WidgetSize {
  if (w >= 3 && h >= 2) return 'xl';
  if (w >= 2 && h >= 2) return 'lg';
  if (w >= 2) return 'wide';
  if (h >= 2) return 'tall';
  return 'sm';
}

/* ------------------------------------------------------------------ *
 * Layout
 * ------------------------------------------------------------------ */

interface Placement {
  id: string;
  col: number;
  row: number;
  w: number;
  h: number;
}

interface Box {
  col: number;
  row: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box) => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;

const contains = (outer: Box, inner: Box) =>
  inner.col >= outer.col && inner.row >= outer.row && inner.col + inner.w <= outer.col + outer.w && inner.row + inner.h <= outer.row + outer.h;

function spanOf(item: WidgetItem, columns: number) {
  return { w: Math.min(SPANS[item.size].col, columns), h: SPANS[item.size].row };
}

/**
 * Places every widget. Tries an exact tiling first (no gaps, no stretching);
 * falls back to a row packer that grows widgets to close gaps.
 */
export function layout(items: readonly WidgetItem[], columns: number): Placement[] {
  if (columns < 1 || items.length === 0) return [];
  return tile(items, columns) ?? pack(items, columns);
}

const TILING_BUDGET = 20000;

/**
 * Exact tiling. The first empty cell in reading order takes the earliest
 * widget that fits there and still lets the rest be placed.
 */
function tile(items: readonly WidgetItem[], columns: number): Placement[] | null {
  const spans = items.map((item) => spanOf(item, columns));
  const area = spans.reduce((n, s) => n + s.w * s.h, 0);
  const rows = Math.ceil(area / columns);
  const grid: boolean[] = new Array(rows * columns).fill(false);
  const used: boolean[] = new Array(items.length).fill(false);
  const out: Placement[] = [];
  let budget = TILING_BUDGET;

  const fits = (w: number, h: number, r: number, c: number) => {
    if (c + w > columns || r + h > rows) return false;
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (grid[y * columns + x]) return false;
    return true;
  };
  const mark = (w: number, h: number, r: number, c: number, v: boolean) => {
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) grid[y * columns + x] = v;
  };

  const place = (count: number): boolean => {
    if (count === items.length) return true;
    if (--budget < 0) return false;
    const i = grid.indexOf(false);
    if (i < 0) return false;
    const r = Math.floor(i / columns);
    const c = i % columns;
    // Widgets of the same shape are interchangeable at this cell.
    const tried = new Set<string>();
    for (let k = 0; k < items.length; k++) {
      if (used[k]) continue;
      const { w, h } = spans[k]!;
      const shape = `${w}x${h}`;
      if (tried.has(shape) || !fits(w, h, r, c)) continue;
      tried.add(shape);
      used[k] = true;
      mark(w, h, r, c, true);
      out.push({ id: items[k]!.id, col: c, row: r, w, h });
      if (place(count + 1)) return true;
      out.pop();
      mark(w, h, r, c, false);
      used[k] = false;
    }
    return false;
  };

  return place(0) ? out : null;
}

/** Fallback: fill rows in order, then widen widgets to close each row. */
function pack(items: readonly WidgetItem[], columns: number): Placement[] {
  const out: Placement[] = [];
  let row = 0;
  let queue = items.map((item) => ({ id: item.id, ...spanOf(item, columns) }));

  while (queue.length > 0) {
    const height = Math.max(...queue.slice(0, columns).map((q) => q.h));
    const cells: boolean[] = new Array(height * columns).fill(false);
    const band: Placement[] = [];
    const rest: typeof queue = [];

    for (const q of queue) {
      let spot = -1;
      for (let i = 0; i < cells.length && spot < 0; i++) {
        const r = Math.floor(i / columns);
        const c = i % columns;
        if (c + q.w > columns || r + q.h > height) continue;
        let free = true;
        for (let y = r; y < r + q.h && free; y++) for (let x = c; x < c + q.w && free; x++) if (cells[y * columns + x]) free = false;
        if (free) spot = i;
      }
      if (spot < 0 || rest.length > 0) {
        rest.push(q);
        continue;
      }
      const r = Math.floor(spot / columns);
      const c = spot % columns;
      for (let y = r; y < r + q.h; y++) for (let x = c; x < c + q.w; x++) cells[y * columns + x] = true;
      band.push({ id: q.id, col: c, row: r, w: q.w, h: q.h });
    }

    // Grow widgets right, then down, into any cell left empty.
    for (let i = 0; i < cells.length; i++) {
      if (cells[i]) continue;
      const r = Math.floor(i / columns);
      const c = i % columns;
      const left = band.find((p) => p.col + p.w === c && p.row <= r && p.row + p.h > r && p.h === 1);
      const above = band.find((p) => p.row + p.h === r && p.col === c && p.w === 1);
      const grow = left ?? above;
      if (!grow) continue;
      if (grow === left) grow.w += 1;
      else grow.h += 1;
      cells[i] = true;
    }

    out.push(...band.map((p) => ({ ...p, row: p.row + row })));
    row += height;
    queue = rest;
  }
  return out;
}

/** Reorders `items` to match the reading order of their layout. */
function canonical<T extends WidgetItem>(items: T[], columns: number): T[] {
  const places = layout(items, columns);
  if (places.length !== items.length) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const sorted = [...places].sort((a, b) => a.row - b.row || a.col - b.col).map((p) => byId.get(p.id) as T);
  if (sorted.every((item, i) => item === items[i])) return items;
  // Only adopt the reading order when it produces the same layout.
  const at = new Map(places.map((p) => [p.id, p]));
  const same = layout(sorted, columns).every((p) => {
    const q = at.get(p.id);
    return q && q.col === p.col && q.row === p.row && q.w === p.w && q.h === p.h;
  });
  return same ? sorted : items;
}

function moveTo<T extends WidgetItem>(items: T[], id: string, index: number): T[] {
  const from = items.findIndex((item) => item.id === id);
  if (from < 0 || from === index || index < 0 || index >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(index, 0, moved!);
  return next;
}

const sameOrder = (a: readonly WidgetItem[], b: readonly WidgetItem[]) => a.length === b.length && a.every((item, i) => item.id === b[i]!.id);

const sameItems = (a: readonly WidgetItem[], b: readonly WidgetItem[]) =>
  a.length === b.length && a.every((item, i) => item.id === b[i]!.id && item.size === b[i]!.size && item.label === b[i]!.label);

/* ------------------------------------------------------------------ *
 * Drop target selection
 * ------------------------------------------------------------------ */

/** Viewport rectangle of a widget in the settled layout. */
interface Slot {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Candidate<T> {
  order: T[];
  slot: Slot;
}

/** Fraction of a slot the dragged widget's centre must enter to take it. */
const ENTER = 0.18;

/**
 * Picks the arrangement whose slot for `id` is nearest to the dragged
 * widget's centre, or null to keep the current one.
 *
 * Candidates are measured to a slot shrunk by `ENTER`; the current slot is
 * measured unshrunk. Every accepted move therefore strictly reduces that
 * distance, which rules out oscillating between arrangements.
 */
function choose<T>(home: Slot, candidates: Candidate<T>[], cx: number, cy: number): T[] | null {
  const distance = (s: Slot, inset: number) => {
    const ix = (s.right - s.left) * inset;
    const iy = (s.bottom - s.top) * inset;
    const dx = Math.max(s.left + ix - cx, 0, cx - (s.right - ix));
    const dy = Math.max(s.top + iy - cy, 0, cy - (s.bottom - iy));
    return Math.hypot(dx, dy);
  };
  const toCentre = (s: Slot) => Math.hypot((s.left + s.right) / 2 - cx, (s.top + s.bottom) / 2 - cy);

  let best = distance(home, 0);
  if (best === 0) return null;
  let pick: T[] | null = null;
  let bestCentre = Infinity;
  for (const { order, slot } of candidates) {
    const d = distance(slot, ENTER);
    const c = toCentre(slot);
    // On a tie the earlier candidate wins; group swaps are listed first.
    if (d < best || (d === best && pick && c < bestCentre)) {
      best = d;
      bestCentre = c;
      pick = order;
    }
  }
  return pick;
}

/**
 * Every arrangement one move away from `items`:
 * - group swaps: a same-shaped area filled entirely by smaller widgets trades
 *   places with the dragged widget, keeping its internal arrangement;
 * - sequence moves: the dragged widget takes another index.
 */
function candidatesFor<T extends WidgetItem>(items: T[], id: string, columns: number, toSlot: (box: Box) => Slot): Candidate<T>[] {
  const places = layout(items, columns);
  const me = places.find((p) => p.id === id);
  if (!me) return [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const rows = Math.max(...places.map((p) => p.row + p.h));
  const out: Candidate<T>[] = [];

  for (let row = 0; row + me.h <= rows; row++) {
    for (let col = 0; col + me.w <= columns; col++) {
      const area = { col, row, w: me.w, h: me.h };
      if (overlaps(area, me)) continue;
      const group = places.filter((p) => overlaps(p, area));
      if (group.length < 2 || !group.every((p) => contains(area, p))) continue;
      const moved = places.map((p) =>
        p.id === id ? { ...p, col, row } : group.includes(p) ? { ...p, col: p.col - col + me.col, row: p.row - row + me.row } : p,
      );
      moved.sort((a, b) => a.row - b.row || a.col - b.col);
      out.push({ order: moved.map((p) => byId.get(p.id) as T), slot: toSlot(area) });
    }
  }

  const from = items.findIndex((item) => item.id === id);
  for (let i = 0; i < items.length; i++) {
    if (i === from) continue;
    const order = moveTo(items, id, i);
    const p = layout(order, columns).find((q) => q.id === id);
    if (p) out.push({ order, slot: toSlot(p) });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Motion
 * ------------------------------------------------------------------ */

const SPRING = { type: 'spring', visualDuration: 0.42, bounce: 0.08 } as const;
const LIFT = { type: 'spring', visualDuration: 0.28, bounce: 0.14 } as const;
const LIFT_SCALE = 1.025;
/** Minimum time between two reorders during a drag. */
const SETTLE_MS = 40;
/** How long the drop outline stays visible. */
const LANDED_MS = 620;
/** Touch: hold time before a widget lifts. */
const LONG_PRESS_MS = 350;
/** Touch: movement allowed during the hold before it counts as a scroll. */
const PRESS_SLOP = 8;
// Same number of layers in both, so the shadow can interpolate. (Motion cannot tween CSS variables.)
const SHADOW_REST = '0px 1px 2px 0px rgba(0,0,0,0.04), 0px 0px 0px 0px rgba(0,0,0,0)';
const SHADOW_LIFTED = '0px 28px 60px -16px rgba(0,0,0,0.32), 0px 10px 24px -8px rgba(0,0,0,0.18)';


/* ------------------------------------------------------------------ *
 * Liquid sizing
 * ------------------------------------------------------------------ */

/** Pointer-driven resizing, used by a widget's own resize handle. */
export interface WidgetCell {
  /** Pull the card toward this pixel size. The grid cell snaps separately; the card follows like a fluid. */
  drive: (width: number, height: number) => void;
  /** Let go: the card flows into its cell. */
  release: () => void;
}

export const CellContext = createContext<WidgetCell | null>(null);

/** The surrounding widget cell, for controls that resize it by hand. Null outside a grid. */
export const useWidgetCell = () => useContext(CellContext);

const LIQUID = { stiffness: 380, damping: 26, mass: 0.8 } as const;
/** Fraction of spring velocity (px/s) that becomes squash and stretch, and its cap. */
const STRETCH_PER_VELOCITY = 1 / 9000;
const STRETCH_MAX = 0.028;
const LIQUID_FALLBACK_MS = 900;

const clampStretch = (v: number) => Math.max(-STRETCH_MAX, Math.min(STRETCH_MAX, v * STRETCH_PER_VELOCITY));

/**
 * Lets a widget card leave its grid cell and spring between sizes. The card
 * becomes absolutely sized on springs for as long as it is moving, stretches a
 * little with its own velocity, then hands back to the cell.
 */
export function useLiquidBox(cell: RefObject<HTMLElement | null>, card: RefObject<HTMLElement | null>) {
  const width = useSpring(0, LIQUID);
  const height = useSpring(0, LIQUID);
  const live = useRef(false);
  const driving = useRef(false);
  const timer = useRef(0);

  const paint = useCallback(() => {
    const el = card.current;
    if (!el || !live.current) return;
    el.style.width = `${width.get()}px`;
    el.style.height = `${height.get()}px`;
    const sx = 1 + clampStretch(width.getVelocity());
    const sy = 1 + clampStretch(height.getVelocity());
    el.style.scale = `${sx.toFixed(4)} ${sy.toFixed(4)}`;
  }, [card, width, height]);

  const end = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!live.current || driving.current) return;
    live.current = false;
    const el = card.current;
    if (el) {
      el.style.position = '';
      el.style.left = '';
      el.style.top = '';
      el.style.width = '';
      el.style.height = '';
      el.style.scale = '';
      el.style.transformOrigin = '';
      el.classList.remove('is-liquid');
    }
    cell.current?.classList.remove('is-liquid');
  }, [card, cell]);

  const begin = useCallback(
    (fromW: number, fromH: number) => {
      const el = card.current;
      if (!el) return false;
      if (!live.current) {
        live.current = true;
        el.style.position = 'absolute';
        el.style.left = '0';
        el.style.top = '0';
        el.style.transformOrigin = 'top left';
        el.classList.add('is-liquid');
        cell.current?.classList.add('is-liquid');
        width.jump(fromW);
        height.jump(fromH);
        paint();
      }
      return true;
    },
    [card, cell, width, height, paint],
  );

  useEffect(() => {
    const stop = [width.on('change', paint), height.on('change', paint)];
    const settled = () => {
      if (!width.isAnimating() && !height.isAnimating()) end();
    };
    stop.push(width.on('animationComplete', settled), height.on('animationComplete', settled));
    return () => {
      stop.forEach((off) => off());
      window.clearTimeout(timer.current);
      end();
    };
  }, [width, height, paint, end]);

  const flowTo = useCallback(
    (w: number, h: number) => {
      width.set(w);
      height.set(h);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(end, LIQUID_FALLBACK_MS);
    },
    [width, height, end],
  );

  const api = useMemo<WidgetCell>(
    () => ({
      drive: (w, h) => {
        const el = card.current;
        if (!el) return;
        driving.current = true;
        window.clearTimeout(timer.current);
        if (begin(el.offsetWidth, el.offsetHeight)) {
          width.set(w);
          height.set(h);
        }
      },
      release: () => {
        driving.current = false;
        const c = cell.current;
        if (!c || !live.current) return;
        flowTo(c.offsetWidth, c.offsetHeight);
      },
    }),
    [card, cell, begin, width, height, flowTo],
  );

  /** Springs from the previous pixel size to the new one after the cell changed shape (cycle button, programmatic resize). */
  const flip = useCallback(
    (from: { w: number; h: number }, to: { w: number; h: number }) => {
      if (driving.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      if (Math.abs(from.w - to.w) < 1 && Math.abs(from.h - to.h) < 1) return;
      if (begin(from.w, from.h)) flowTo(to.w, to.h);
    },
    [begin, flowTo],
  );

  return { api, flip };
}

/* ------------------------------------------------------------------ *
 * Widget
 * ------------------------------------------------------------------ */

interface Press {
  timer: number;
  pointerId: number;
  x: number;
  y: number;
}

type Phase = 'idle' | 'holding' | 'lifted';

interface WidgetHandlers {
  start: (id: string) => void;
  drag: () => void;
  end: (id: string) => void;
  key: (e: ReactKeyboardEvent, id: string) => void;
  /** True while the click that follows a drop should be ignored. */
  swallow: () => boolean;
  /** Ignore the next click (called when a pointer is released after a drag). */
  suppressClick: () => void;
}

const Widget = memo(function Widget({
  item,
  col,
  row,
  w,
  h,
  columns,
  rows,
  editable,
  held,
  raised,
  landed,
  handlers,
  hintId,
  position,
  count,
  renderItem,
}: {
  item: WidgetItem;
  col: number;
  row: number;
  w: number;
  h: number;
  columns: number;
  rows: number;
  editable: boolean;
  held: boolean;
  raised: boolean;
  landed: boolean;
  handlers: WidgetHandlers;
  hintId: string;
  /** 1-based position in reading order, for assistive technology. */
  position: number;
  count: number;
  renderItem?: (item: WidgetItem, size: WidgetSize) => ReactNode;
}) {
  const controls = useDragControls();
  const node = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const liquid = useLiquidBox(node, card);
  // Pixel size of the cell last time its grid span changed, so a new span can spring from it.
  const lastBox = useRef<{ w: number; h: number; cols: number } | null>(null);
  const press = useRef<Press | null>(null);
  const lifted = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');

  useIsoLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    const next = { w: el.offsetWidth, h: el.offsetHeight, cols: columns };
    const was = lastBox.current;
    lastBox.current = next;
    // Same column count: the span changed, not the window. Spring between the two sizes.
    if (was && was.cols === next.cols) liquid.flip(was, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h, columns]);

  const release = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    lifted.current = false;
    cleanup.current?.();
    cleanup.current = null;
    setPhase('idle');
  }, []);

  useEffect(() => {
    const el = node.current;
    if (!el) return;
    // While lifted, touch movement drags the widget instead of the page.
    const block = (e: TouchEvent) => {
      if (lifted.current) e.preventDefault();
    };
    el.addEventListener('touchmove', block, { passive: false });
    return () => {
      el.removeEventListener('touchmove', block);
      if (press.current) window.clearTimeout(press.current.timer);
      cleanup.current?.();
    };
  }, []);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (!editable || e.button !== 0 || !e.isPrimary) return;
    // Controls inside a widget (remove, resize) keep their own clicks.
    if ((e.target as HTMLElement).closest('[data-widget-control]')) return;
    if (e.pointerType !== 'touch') {
      controls.start(e);
      return;
    }
    if (press.current || lifted.current) return;
    const origin = e.nativeEvent;
    const pointerId = e.pointerId;
    setPhase('holding');
    press.current = {
      pointerId,
      x: e.clientX,
      y: e.clientY,
      timer: window.setTimeout(() => {
        press.current = null;
        lifted.current = true;
        setPhase('lifted');
        navigator.vibrate?.(10);
        controls.start(origin);
        const done = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          handlers.suppressClick();
          release();
        };
        window.addEventListener('pointerup', done);
        window.addEventListener('pointercancel', done);
        cleanup.current = () => {
          window.removeEventListener('pointerup', done);
          window.removeEventListener('pointercancel', done);
        };
      }, LONG_PRESS_MS),
    };
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const p = press.current;
    if (p && e.pointerId === p.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP) release();
  };

  const onPointerEnd = (e: ReactPointerEvent) => {
    if (press.current?.pointerId === e.pointerId) release();
  };

  // A short diagonal stagger, capped so a tall board never keeps the owner waiting.
  const delay = Math.min(0.24, (col / Math.max(columns, 1) + row / Math.max(rows, 1)) * 0.16);

  return (
    <motion.div
      ref={node}
      role="listitem"
      data-slot="widget"
      data-widget-id={item.id}
      tabIndex={editable ? 0 : undefined}
      aria-label={item.label ?? `${SIZE_LABELS[item.size]} widget`}
      aria-describedby={editable ? hintId : undefined}
      aria-posinset={position}
      aria-setsize={count}
      layout="position"
      drag={editable}
      dragListener={false}
      dragControls={controls}
      dragSnapToOrigin
      dragMomentum={false}
      onDragStart={() => handlers.start(item.id)}
      onDrag={handlers.drag}
      onDragEnd={() => handlers.end(item.id)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onContextMenu={(e) => {
        if (phase !== 'idle') e.preventDefault();
      }}
      onKeyDown={(e) => handlers.key(e, item.id)}
      onClickCapture={(e) => {
        if (handlers.swallow() || (editable && (e.target as HTMLElement).closest('a'))) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      animate={{
        scale: phase === 'holding' ? 0.97 : phase === 'lifted' ? LIFT_SCALE : 1,
        boxShadow: phase === 'lifted' ? SHADOW_LIFTED : SHADOW_REST,
      }}
      whileDrag={{ scale: LIFT_SCALE, boxShadow: SHADOW_LIFTED, transition: LIFT }}
      transition={SPRING}
      className={`wgrid__item${editable ? ' is-editable' : ''}`}
      style={{
        gridColumn: `${col + 1} / span ${w}`,
        gridRow: `${row + 1} / span ${h}`,
        zIndex: held ? 20 : raised ? 10 : 0,
      }}
    >
      <motion.div
        ref={card}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', visualDuration: 0.55, bounce: 0, delay }}
        className={`wgrid__card${landed ? ' is-landed' : ''}`}
      >
        <CellContext.Provider value={liquid.api}>{renderItem?.(item, sizeOf(w, h))}</CellContext.Provider>
      </motion.div>
    </motion.div>
  );
});

/* ------------------------------------------------------------------ *
 * Grid
 * ------------------------------------------------------------------ */

export function DraggableWidgetGrid<T extends WidgetItem = WidgetItem>({
  items: givenItems,
  onChange,
  renderItem,
  editable = true,
  maxColumns = 4,
  cellSize = 215,
  rowHeight,
  gap = 12,
  radius = 24,
  evenColumns = false,
  className = '',
}: DraggableWidgetGridProps<T>) {
  const [items, setItems] = useState<T[]>(() => givenItems ?? (DEFAULT_ITEMS as T[]));
  const grid = useRef<HTMLDivElement | null>(null);
  const hintId = useId();
  const minColumns = Math.min(2, Math.max(1, maxColumns));

  const [metrics, setMetrics] = useState({ unit: 0, columns: 0 });
  useIsoLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (width < 1) return;
      const fit = Math.max(minColumns, Math.min(maxColumns, Math.round(width / cellSize)));
      const columns = evenColumns && fit > 2 && fit % 2 ? fit - 1 : fit;
      const unit = (width - gap * (columns - 1)) / columns;
      setMetrics((was) => (was.columns === columns && Math.abs(was.unit - unit) < 0.5 ? was : { unit, columns }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [maxColumns, minColumns, cellSize, gap, evenColumns]);

  const columns = metrics.columns || Math.max(minColumns, maxColumns);
  const placements = useMemo(() => layout(items, columns), [items, columns]);
  const rows = placements.reduce((n, p) => Math.max(n, p.row + p.h), 0);

  // Latest values for event handlers that outlive a render.
  const latest = useRef({ items, metrics, onChange });
  latest.current.metrics = metrics;
  latest.current.onChange = onChange;
  useIsoLayoutEffect(() => {
    latest.current.items = items;
  }, [items]);

  const commit = useCallback((next: T[]) => {
    latest.current.items = next;
    setItems(next);
  }, []);

  const dragging = useRef<string | null>(null);

  // Follow the parent: widgets added, removed or resized after mount. A drop
  // reports its order through onChange, so the echo matches and is ignored.
  useIsoLayoutEffect(() => {
    if (!givenItems || dragging.current) return;
    if (!sameItems(givenItems, latest.current.items)) commit(givenItems);
  }, [givenItems, commit]);

  const toSlot = useCallback(
    (box: Box): Slot => {
      const el = grid.current;
      const { unit } = latest.current.metrics;
      const rect = el?.getBoundingClientRect();
      const colStep = unit + gap;
      const rowStep = Math.round(unit) + gap;
      const left = (rect?.left ?? 0) + box.col * colStep;
      const top = (rect?.top ?? 0) + box.row * rowStep;
      return { left, top, right: left + box.w * colStep - gap, bottom: top + box.h * rowStep - gap };
    },
    [gap],
  );

  /* Drag state. React only re-renders on lift, reorder and drop. */
  const [held, setHeld] = useState<string | null>(null);
  const [raised, setRaised] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const startOrder = useRef<T[] | null>(null);
  const frame = useRef(0);
  const lastMove = useRef(0);
  const swallowUntil = useRef(0);
  const ring = useRef(0);
  const refocus = useRef<string | null>(null);

  const step = useCallback(
    (force = false) => {
      frame.current = 0;
      const id = dragging.current;
      const { items: current, metrics: m } = latest.current;
      const el = id ? (grid.current?.querySelector(`[data-widget-id="${CSS.escape(id)}"]`) as HTMLElement | null) : null;
      if (!id || !el || !m.columns) return;
      const now = performance.now();
      if (!force && now - lastMove.current < SETTLE_MS) {
        // Try again next frame, so a widget held still still settles.
        frame.current = requestAnimationFrame(() => step());
        return;
      }
      const me = layout(current, m.columns).find((p) => p.id === id);
      if (!me) return;
      const r = el.getBoundingClientRect();
      const order = choose(toSlot(me), candidatesFor(current, id, m.columns, toSlot), r.left + r.width / 2, r.top + r.height / 2);
      if (!order) return;
      lastMove.current = now;
      commit(canonical(order, m.columns));
    },
    [toSlot, commit],
  );

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      window.clearTimeout(ring.current);
    },
    [],
  );

  // Keep keyboard focus on a widget after it moves in the DOM.
  useIsoLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    refocus.current = null;
    const el = grid.current?.querySelector(`[data-widget-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    el?.focus();
  }, [items]);

  const handlers: WidgetHandlers = useMemo(
    () => ({
      start: (id) => {
        dragging.current = id;
        startOrder.current = latest.current.items;
        lastMove.current = 0;
        setHeld(id);
        setRaised(id);
        // The click fired on release must not reach the widget's content.
        window.addEventListener(
          'pointerup',
          () => {
            swallowUntil.current = performance.now() + 300;
          },
          { once: true, capture: true },
        );
      },
      drag: () => {
        if (!frame.current) frame.current = requestAnimationFrame(() => step());
      },
      end: (id) => {
        cancelAnimationFrame(frame.current);
        step(true);
        frame.current = 0;
        dragging.current = null;
        setHeld(null);
        setLanded(id);
        window.clearTimeout(ring.current);
        ring.current = window.setTimeout(() => {
          setLanded(null);
          setRaised(null);
        }, LANDED_MS);
        const before = startOrder.current;
        startOrder.current = null;
        const after = latest.current.items;
        if (before && !sameOrder(before, after)) latest.current.onChange?.(after);
      },
      key: (e, id) => {
        if (!editable || !e.altKey) return;
        if ((e.target as HTMLElement).closest('input, textarea, select')) return;
        const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!delta) return;
        e.preventDefault();
        const { items: current, metrics: m } = latest.current;
        const cols = m.columns || maxColumns;
        const from = current.findIndex((item) => item.id === id);
        // Step until the layout actually changes.
        for (let to = from + delta; to >= 0 && to < current.length; to += delta) {
          const next = canonical(moveTo(current, id, to), cols);
          if (sameOrder(next, current)) continue;
          refocus.current = id;
          commit(next);
          latest.current.onChange?.(next);
          return;
        }
      },
      swallow: () => performance.now() < swallowUntil.current,
      suppressClick: () => {
        swallowUntil.current = performance.now() + 300;
      },
    }),
    [step, commit, editable, maxColumns],
  );

  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  /*
   * DOM order stays fixed; only grid placement changes. Moving elements in
   * the DOM restarts Motion's mount animation in some React versions, which
   * made rearranged widgets fade out and back in. The visual position is
   * exposed through aria-posinset instead.
   */
  const domOrder = useRef(items.map((item) => item.id));
  domOrder.current = domOrder.current.filter((id) => byId.has(id));
  for (const item of items) if (!domOrder.current.includes(item.id)) domOrder.current.push(item.id);
  const placementById = new Map(placements.map((p) => [p.id, p]));
  const visualIndex = new Map([...placements].sort((a, b) => a.row - b.row || a.col - b.col).map((p, i) => [p.id, i]));

  return (
    <MotionConfig reducedMotion="user">
      <div className={`wgrid ${className}`} style={{ '--widget-radius': `${radius}px` } as CSSProperties}>
        {editable && (
          <p id={hintId} className="sr-only">
            Drag to rearrange. On touch screens, press and hold first. With a keyboard, hold Alt and press the arrow keys.
          </p>
        )}
        <div
          ref={grid}
          role="list"
          data-slot="widget-grid"
          className="wgrid__grid"
          style={{
            gap,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            // Proportional cells: row height can be configured or derived compactly.
            gridAutoRows: rowHeight
              ? typeof rowHeight === 'function'
                ? `${rowHeight(metrics.unit)}px`
                : `${rowHeight}px`
              : metrics.unit
                ? `${Math.round(metrics.unit * 0.72)}px`
                : `minmax(${cellSize * 0.7}px, auto)`,
          }}
        >
          {domOrder.current.map((id) => {
            const item = byId.get(id);
            const p = placementById.get(id);
            if (!item || !p) return null;
            return (
              <Widget
                key={id}
                position={(visualIndex.get(id) ?? 0) + 1}
                count={placements.length}
                item={item}
                col={p.col}
                row={p.row}
                w={p.w}
                h={p.h}
                columns={columns}
                rows={rows}
                editable={editable}
                held={held === p.id}
                raised={raised === p.id}
                landed={landed === p.id}
                handlers={handlers}
                hintId={hintId}
                renderItem={renderItem as ((item: WidgetItem, size: WidgetSize) => ReactNode) | undefined}
              />
            );
          })}
        </div>
      </div>
    </MotionConfig>
  );
}

export default DraggableWidgetGrid;
