/**
 * Free widget grid: Home's board. Widgets sit on a fine 48-column grid; two never overlap.
 *
 * - Moving: drag a widget by its grip at any time, or from anywhere on it while editing. It follows the
 *   pointer, neighbours make room as it passes (moveInLayout) and an outline shows where it will land.
 *   The arrow keys move it from the grip, and Alt + arrow keys while editing.
 * - Resizing is the widget's own handle (WidgetResizeHandles), through `useWidgetCell`; the card
 *   flows like a liquid between sizes (useLiquidBox).
 * - Geometry lives in free-layout.ts so this file only draws and listens.
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { MotionConfig, motion, useDragControls } from 'motion/react';

import { contentSize, FINER, GRID_COLUMNS, MIN_H, needsPreview, type Placed } from './free-layout';
import { CellContext, useLiquidBox, type WidgetSize } from './draggable-widget-grid';
import './free-widget-grid.css';

export interface FreeGridItem extends Placed {
  label?: string;
}

export interface FreeWidgetGridProps<T extends FreeGridItem> {
  items: readonly T[];
  /** A widget was picked up: returns where to report each cell it is dragged over, from the layout as it was then. */
  onMoveStart: (id: string) => (col: number, row: number) => void;
  /** The widget was put down. */
  onMoveEnd: () => void;
  /** One keyboard step in a direction. */
  onNudge: (id: string, dx: number, dy: number) => void;
  /** `size` is the content layout that fits; `tiny` means too small for any layout: draw a compact tile. */
  renderItem: (item: T, size: WidgetSize, tiny: boolean) => ReactNode;
  /** Extra style for one item's card: the owner's colors. */
  cardStyle?: (id: string) => CSSProperties | undefined;
  /** Customize is open: the whole widget drags and the cells show. */
  editable?: boolean;
  /** Desktop mode: grabbing any non-interactive part of a widget drags it directly across your desktop. */
  dragHeaders?: boolean;
  /** Desktop mode: fixed single-screen canvas filling the viewport height with zero scrolling and click-through hit attrs. */
  desktopCanvas?: boolean;
  /** Reports how many vertical grid rows fit in the visible desktop viewport. */
  onMaxRowsChange?: (maxRows: number) => void;
  gap?: number;
  radius?: number;
  /** Empty rows kept below the lowest widget while editing, so there is room to drop into. */
  spareRows?: number;
  className?: string;
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const SPRING = { type: 'spring', visualDuration: 0.42, bounce: 0.08 } as const;
const LIFT = { type: 'spring', visualDuration: 0.28, bounce: 0.14 } as const;
const LIFT_SCALE = 1.02;
const SHADOW_REST = '0px 1px 2px 0px rgba(0,0,0,0.04), 0px 0px 0px 0px rgba(0,0,0,0)';
const SHADOW_LIFTED = '0px 28px 60px -16px rgba(0,0,0,0.32), 0px 10px 24px -8px rgba(0,0,0,0.18)';
/** Row pitch in pixels for a column pitch, between a floor and a ceiling: on an ultrawide the widgets get wider, not taller. */
const rowPitch = (column: number, gap: number): number => {
  const coarse = Math.round((column * FINER - gap) * 0.5);
  return Math.round((Math.max(14, Math.min(72, coarse)) + gap) / FINER);
};
/** Within this many pixels of the scroll area's top or bottom a drag scrolls it. */
const SCROLL_EDGE = 72;

interface Handlers {
  start: (id: string) => void;
  end: () => void;
  key: (e: ReactKeyboardEvent, id: string) => void;
  swallow: () => boolean;
}

const Cell = memo(function Cell({
  item,
  editable,
  dragHeaders,
  desktopCanvas,
  held,
  handlers,
  hintId,
  render,
  size,
  tiny,
  rowKey,
  cardStyle,
}: {
  item: FreeGridItem;
  size: WidgetSize;
  tiny: boolean;
  editable: boolean;
  dragHeaders: boolean;
  desktopCanvas: boolean;
  held: boolean;
  handlers: Handlers;
  hintId: string;
  render: (item: FreeGridItem, size: WidgetSize, tiny: boolean) => ReactNode;
  rowKey: number;
  cardStyle?: CSSProperties;
}) {
  const controls = useDragControls();
  const node = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const liquid = useLiquidBox(node, card);
  const lastBox = useRef<{ w: number; h: number } | null>(null);

  // A new span: spring the card from its old pixel size to the new one.
  useIsoLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    const next = { w: el.offsetWidth, h: el.offsetHeight };
    const was = lastBox.current;
    lastBox.current = next;
    if (was) liquid.flip(was, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.w, item.h]);

  return (
    <motion.div
      ref={node}
      role="listitem"
      data-slot="widget"
      data-widget-id={item.id}
      data-canvas-hit={desktopCanvas ? 'true' : undefined}
      tabIndex={editable ? 0 : undefined}
      aria-label={item.label ?? 'Widget'}
      aria-describedby={editable ? hintId : undefined}
      layout="position"
      drag
      dragListener={false}
      dragControls={controls}
      dragSnapToOrigin
      dragMomentum={false}
      onDragStart={() => handlers.start(item.id)}
      onDragEnd={handlers.end}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const target = e.target as HTMLElement;
        const onGrip = Boolean(target.closest('[data-widget-grip]'));
        const onInteractive = Boolean(
          target.closest('button, a, input, textarea, select, [role="button"], [data-widget-control], [contenteditable="true"], webview'),
        );
        const onHeader = dragHeaders && Boolean(target.closest('.hw__head, .hb-accounts__head')) && !onInteractive;
        const onDesktopBody = desktopCanvas && !onInteractive;
        if (!onGrip && !onHeader && !onDesktopBody && (!editable || target.closest('[data-widget-control]'))) return;
        controls.start(e);
      }}
      onKeyDown={(e) => handlers.key(e, item.id)}
      onClickCapture={(e) => {
        if (handlers.swallow() || (editable && (e.target as HTMLElement).closest('a'))) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      animate={{ boxShadow: held ? SHADOW_LIFTED : SHADOW_REST }}
      whileDrag={{ scale: LIFT_SCALE, boxShadow: SHADOW_LIFTED, transition: LIFT }}
      transition={SPRING}
      className={`fgrid__item${editable ? ' is-editable' : ''}${held ? ' is-held' : ''}`}
      style={{ gridColumn: `${item.col + 1} / span ${item.w}`, gridRow: `${item.row + 1} / span ${item.h}`, zIndex: held ? 20 : 0 }}
    >
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', visualDuration: 0.5, bounce: 0, delay: Math.min(0.24, rowKey * 0.012) }}
        className="fgrid__card"
        style={cardStyle}
        ref={card}
      >
        <CellContext.Provider value={liquid.api}>{render(item, size, tiny)}</CellContext.Provider>
      </motion.div>
    </motion.div>
  );
});

export function FreeWidgetGrid<T extends FreeGridItem>({ items, onMoveStart, onMoveEnd, onNudge, renderItem, cardStyle, editable = true, dragHeaders = false, desktopCanvas = false, onMaxRowsChange, gap = 14, radius = 18, spareRows = 24, className = '' }: FreeWidgetGridProps<T>) {
  const grid = useRef<HTMLDivElement | null>(null);
  const hintId = useId();
  /** Column and row pitch in pixels, the space between widgets included, plus visible row count for desktop canvas. */
  const [metrics, setMetrics] = useState({ column: 0, row: 0, maxRows: 28 });

  useIsoLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      // Grid tracks and container queries use CSS pixels, even with custom text zoom.
      const width = el.clientWidth;
      if (width < 1) return;
      const column = width / GRID_COLUMNS;
      const row = rowPitch(column, gap);
      const hostHeight = el.parentElement?.clientHeight || el.clientHeight;
      const maxRows = desktopCanvas && hostHeight > row ? Math.max(MIN_H, Math.floor(hostHeight / row)) : 28;
      setMetrics((was) => (Math.abs(was.column - column) < 0.1 && was.row === row && was.maxRows === maxRows ? was : { column, row, maxRows }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (desktopCanvas && el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [gap, desktopCanvas]);

  useEffect(() => {
    if (desktopCanvas && metrics.row > 0) onMaxRowsChange?.(metrics.maxRows);
  }, [desktopCanvas, metrics.maxRows, metrics.row, onMaxRowsChange]);

  const latest = useRef({ items, metrics, onMoveStart, onMoveEnd, onNudge });
  latest.current = { items, metrics, onMoveStart, onMoveEnd, onNudge };

  const [held, setHeld] = useState<string | null>(null);
  const dragging = useRef<{ id: string; move: (col: number, row: number) => void; col: number; row: number; y: number } | null>(null);
  const frame = useRef(0);
  const swallowUntil = useRef(0);

  const step = useCallback(() => {
    const drag = dragging.current;
    const el = grid.current;
    const { items: current, metrics: m } = latest.current;
    const node = drag && el?.querySelector<HTMLElement>(`[data-widget-id="${CSS.escape(drag.id)}"]`);
    const me = drag && current.find((p) => p.id === drag.id);
    if (!drag || !el || !node || !me || !m.column) return;
    const g = el.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const zoom = g.width / el.clientWidth;
    // From the centre, which the lift's scale leaves where it is.
    const col = Math.round((r.left + r.width / 2 - g.left) / zoom / m.column - me.w / 2);
    const row = Math.round((r.top + r.height / 2 - g.top) / zoom / m.row - me.h / 2);
    if (col === drag.col && row === drag.row) return;
    drag.col = col;
    drag.row = row;
    drag.move(col, row);
  }, []);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // A widget scrolled out of view keeps its looping animations paused (free-widget-grid.css): an
  // infinite pulse or dash still repaints every frame where nobody sees it. An attribute, not a
  // class, so a re-render of the cell leaves it alone.
  const cellIds = items.map((p) => p.id).join('\n');
  useEffect(() => {
    const el = grid.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting);
    });
    el.querySelectorAll('[data-widget-id]').forEach((cell) => observer.observe(cell));
    return () => observer.disconnect();
  }, [cellIds]);

  const handlers = useMemo<Handlers>(
    () => ({
      start: (id) => {
        const me = latest.current.items.find((p) => p.id === id);
        if (!me) return;
        const drag = { id, move: latest.current.onMoveStart(id), col: me.col, row: me.row, y: NaN };
        dragging.current = drag;
        setHeld(id);
        const track = (e: PointerEvent) => { drag.y = e.clientY; };
        window.addEventListener('pointermove', track);
        window.addEventListener('pointerup', () => (swallowUntil.current = performance.now() + 300), { once: true, capture: true });
        let scroller = desktopCanvas ? null : grid.current?.parentElement ?? null;
        while (scroller && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
        const tick = () => {
          if (dragging.current !== drag) return window.removeEventListener('pointermove', track);
          if (scroller && Number.isFinite(drag.y)) {
            const box = scroller.getBoundingClientRect();
            const past = Math.min(0, drag.y - box.top - SCROLL_EDGE) + Math.max(0, drag.y - box.bottom + SCROLL_EDGE);
            if (past) scroller.scrollTop += Math.max(-1, Math.min(1, past / SCROLL_EDGE)) * 16;
          }
          step();
          frame.current = requestAnimationFrame(tick);
        };
        tick();
      },
      end: () => {
        step();
        dragging.current = null;
        setHeld(null);
        latest.current.onMoveEnd();
      },
      key: (e, id) => {
        if (!(e.target as HTMLElement).closest('[data-widget-grip]') && !(editable && e.altKey)) return;
        const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        latest.current.onNudge(id, dx, dy);
      },
      swallow: () => performance.now() < swallowUntil.current,
    }),
    [step, editable],
  );

  const bottom = items.reduce((n, p) => Math.max(n, p.row + p.h), 0);
  const showCells = editable || held !== null;
  const rows = desktopCanvas ? Math.max(metrics.maxRows, MIN_H) : bottom + (showCells ? spareRows : 0);
  const landing = items.find((p) => p.id === held);
  // Stack previews once a two-hundred-pixel card would be under 84 pixels.
  // Customize still edits the saved grid.
  const stacked = !editable && !desktopCanvas && metrics.column > 0 && 2 * FINER * metrics.column - gap < 84;

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`fgrid ${desktopCanvas ? 'is-desktop-canvas ' : ''}${showCells ? 'is-editing' : ''} ${className}`}
        data-canvas-dragging={desktopCanvas && held !== null ? 'true' : undefined}
        style={{ '--widget-radius': `${radius}px` } as CSSProperties}
      >
        {editable ? (
          <p id={hintId} className="sr-only">
            Drag a widget anywhere and the others make room. With a keyboard, hold Alt and press the arrow keys.
          </p>
        ) : null}
        <div
          ref={grid}
          role="list"
          data-slot="widget-grid"
          className={stacked ? 'fgrid__grid is-stacked' : 'fgrid__grid'}
          style={
            {
              gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`,
              gridAutoRows: metrics.row ? `${metrics.row}px` : '24px',
              gridTemplateRows: metrics.row ? `repeat(${rows}, ${metrics.row}px)` : undefined,
              '--fg-cw': `${metrics.column}px`,
              '--fg-rh': `${metrics.row}px`,
              '--fg-gap': `${gap}px`,
            } as CSSProperties
          }
        >
          {landing ? (
            <div className="fgrid__landing" aria-hidden="true" style={{ gridColumn: `${landing.col + 1} / span ${landing.w}`, gridRow: `${landing.row + 1} / span ${landing.h}` }} />
          ) : null}
          {items.map((item, i) => (
            <Cell
              key={item.id}
              cardStyle={cardStyle?.(item.id)}
              item={item}
              editable={editable}
              dragHeaders={dragHeaders}
              desktopCanvas={desktopCanvas}
              held={held === item.id}
              handlers={handlers}
              hintId={hintId}
              rowKey={i}
              size={contentSize(item.w, item.h, metrics.column, metrics.row, gap)}
              tiny={stacked || needsPreview(item.w, item.h, metrics.column, metrics.row, gap)}
              render={renderItem as (item: FreeGridItem, size: WidgetSize, tiny: boolean) => ReactNode}
            />
          ))}
        </div>
      </div>
    </MotionConfig>
  );
}

export default FreeWidgetGrid;
