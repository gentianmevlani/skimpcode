import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { GRID_COLUMNS, MIN_H, MIN_W, resizeFromEdge, snapTo, type Box, type ResizeEdge } from './free-layout';
import { useWidgetCell } from './draggable-widget-grid';

const EDGES: readonly ResizeEdge[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const LABELS: Record<ResizeEdge, string> = {
  n: 'top edge', ne: 'top right corner', e: 'right edge', se: 'bottom right corner',
  s: 'bottom edge', sw: 'bottom left corner', w: 'left edge', nw: 'top left corner',
};

/** Each gesture works from one snapshot so dragging back restores displaced neighbours. */
export function WidgetResizeHandles({ item, neighbours, maxRows, onStart, onEnd }: {
  item: Box & { label: string };
  /** The other widgets: a dragged edge lines up with theirs when it comes close. */
  neighbours: readonly Box[];
  /** Desktop Mode: clamp bottom-edge resizes inside the visible desktop height. */
  maxRows?: number;
  onStart: () => (box: Box) => void;
  onEnd: () => void;
}) {
  const [active, setActive] = useState<ResizeEdge | null>(null);
  const [dims, setDims] = useState<Box | null>(null);
  const cell = useWidgetCell();
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const begin = (e: ReactPointerEvent<HTMLButtonElement>, edge: ResizeEdge) => {
    if (e.button !== 0 || !e.isPrimary || stop.current) return;
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget;
    const grid = grip.closest('.fgrid__grid') as HTMLElement | null;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const style = getComputedStyle(grid);
    const gap = parseFloat(style.getPropertyValue('--fg-gap')) || 0;
    const zoom = rect.width / grid.clientWidth;
    const column = grid.clientWidth / GRID_COLUMNS;
    const row = parseFloat(style.gridAutoRows);
    if (!(column > 0 && row > 0)) return;
    const cols = [0, GRID_COLUMNS, ...neighbours.flatMap((n) => [n.col, n.col + n.w])];
    const rows = [0, ...(maxRows ? [maxRows] : []), ...neighbours.flatMap((n) => [n.row, n.row + n.h])];
    const aligned = (box: Box): Box => {
      let { col, row: top } = box;
      let right = col + box.w;
      let bottom = maxRows ? Math.min(maxRows, top + box.h) : top + box.h;
      if (edge.includes('w')) col = Math.min(snapTo(col, cols), right - MIN_W);
      if (edge.includes('e')) right = Math.max(snapTo(right, cols), col + MIN_W);
      if (edge.includes('n')) top = Math.min(snapTo(top, rows), bottom - MIN_H);
      if (edge.includes('s')) {
        bottom = Math.max(snapTo(bottom, rows), top + MIN_H);
        if (maxRows) bottom = Math.min(maxRows, bottom);
      }
      return { col, row: top, w: right - col, h: bottom - top };
    };
    const startX = e.clientX;
    const startY = e.clientY;
    const pointerId = e.pointerId;
    const original = { col: item.col, row: item.row, w: item.w, h: item.h };
    let current = original;
    const commit = onStart();
    grip.focus();
    try { grip.setPointerCapture(pointerId); } catch { /* Window listeners also handle older previews. */ }
    setActive(edge);
    setDims(original);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const gridNow = grid.getBoundingClientRect();
      const dx = Math.round((ev.clientX - startX + rect.left - gridNow.left) / (zoom * column));
      const dy = Math.round((ev.clientY - startY + rect.top - gridNow.top) / (zoom * row));
      const next = aligned(resizeFromEdge(original, edge, dx, dy));
      if (next.col === current.col && next.row === current.row && next.w === current.w && next.h === current.h) return;
      current = next;
      setDims(next);
      cell?.drive(next.w * column - gap, next.h * row - gap);
      commit(next);
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancelPointer);
      grip.removeEventListener('lostpointercapture', lostCapture);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      stop.current = null;
      try { grip.releasePointerCapture(pointerId); } catch { /* Capture may already have ended. */ }
      setActive(null);
      setDims(null);
      cell?.release();
      onEnd();
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      move(ev);
      finish();
    };
    const cancel = () => { commit(original); finish(); };
    const cancelPointer = (ev: PointerEvent) => { if (ev.pointerId === pointerId) cancel(); };
    const lostCapture = () => cancel();
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    };
    stop.current = finish;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancelPointer);
    grip.addEventListener('lostpointercapture', lostCapture);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
  };

  return <>{EDGES.map((edge) => (
    <button
      key={edge}
      type="button"
      className={`home-widget__resize-handle home-widget__resize-handle--${edge}${active === edge ? ' is-active' : ''}`}
      data-widget-control
      data-resize-edge={edge}
      aria-label={`Resize ${item.label} from the ${LABELS[edge]}`}
      title={`Drag the ${LABELS[edge]} to resize, or use arrow keys`}
      onPointerDown={(e) => begin(e, edge)}
      onKeyDown={(e) => {
        const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        e.stopPropagation();
        onStart()(resizeFromEdge(item, edge, dx, dy));
        onEnd();
      }}
    >
      {edge === 'se' ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
        <path d="M8 2L2 8M9 5L5 9M9 8L8 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg> : null}
      {active === edge && dims ? <span className="home-widget__size-pill">{dims.w} × {dims.h}</span> : null}
    </button>
  ))}</>;
}
