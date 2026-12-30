import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { CANVAS_HIT_ATTR } from './use-click-through';
import type { Placement } from './layout';
import './canvas-widget.css';
import { useFitContent } from './use-fit-content';
import { report } from '../widget-runtime/runtime';

export const MIN_W = 120;
export const MIN_H = 80;
const NUDGE = 10;
/** A card put down on another slides to the free spot it got. No overshoot: Morf moved it, the owner did not throw it. */
const SETTLE = { duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };
/** Held cards lift a little, so the card reads as picked up from the first frame. */
const LIFT = 'scale(1.02)';

/** Where the pointer let go, in screen points: on another monitor, the card follows it there. */
export interface CardDrop {
  screenX: number;
  screenY: number;
}

export interface CanvasCardProps {
  id: string;
  title: string;
  placement: Placement;
  /** `home`: Home's widget brings its own padding. `plain`: no pane at all, for what sits bare on the wallpaper. */
  look?: 'glass' | 'home' | 'plain';
  /** Edit Widgets: the whole card is the handle, and what is in it stops taking clicks. */
  /** The tile's colour family in the Color widget type. */
  tone?: string;
  editing?: boolean;
  /** Its place in the first paint, so a board comes in one card after another. */
  order?: number;
  /** The pointer is on this card: it stays whole while the others fade. */
  hover?: boolean;
  /** Just placed: the card is highlighted for a moment. */
  fresh?: boolean;
  onMove(to: { x: number; y: number; w?: number; h?: number }, drop?: CardDrop): void;
  /** While it is dragged past this window's edge: where the card is, in screen points, for the monitor it is reaching. Null once it is back inside or let go. */
  onCarry?(at: { x: number; y: number; w: number; h: number } | null): void;
  /** A copy of a card being dragged on another monitor: drawn lifted, and it takes no pointer. */
  carried?: boolean;
  /** A card with no way to remove it shows no remove button. */
  onRemove?(): void;
  /** Pinned (Morf's workspace): kept where it is, and not closed by accident. Absent: the card has no pin. */
  pinned?: boolean;
  onPin?(): void;
  children: ReactNode;
}

type Edge = 'se' | 'e' | 's' | 'w' | 'n' | 'ne' | 'nw' | 'sw';
/** Every side and corner, as a window has. The corner the owner reaches for first comes first. */
const EDGES: readonly Edge[] = ['se', 'e', 's', 'w', 'n', 'ne', 'nw', 'sw'];

type Gesture = { mode: 'move' | Edge; startX: number; startY: number; dx: number; dy: number };

/** The grabbed edges follow the pointer, the far ones stay where they are, and the card keeps its smallest size. */
function resized(p: Placement, edge: Edge, dx: number, dy: number): { x: number; y: number; w: number; h: number } {
  let { x, y, w, h } = p;
  if (edge.includes('e')) w = Math.max(MIN_W, w + dx);
  if (edge.includes('s')) h = Math.max(MIN_H, h + dy);
  if (edge.includes('w')) { const next = Math.max(MIN_W, w - dx); x += w - next; w = next; }
  if (edge.includes('n')) { const next = Math.max(MIN_H, h - dy); y += h - next; h = next; }
  return { x, y, w, h };
}

/** The card shell every desktop card shares. Grip, nudge, resize and remove exist only in Edit Widgets (owner, 2026-11-07); otherwise it is only what it shows, its children. */
export function CanvasCard({ id, title, placement, look = 'glass', tone, editing, order, hover, fresh, onMove, onCarry, carried, onRemove, pinned, onPin, children }: CanvasCardProps): ReactElement {
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const start = useRef<Gesture | null>(null);
  const card = useRef<HTMLElement | null>(null);
  // The board's cards (Home's widgets and the top card) fit what they show to the size they were dragged to.
  const body = useRef<HTMLDivElement | null>(null);
  useFitContent(body, look === 'home' || look === 'plain');
  /** Where the pointer let go of the card, until the layout has answered with where it really goes. */
  const dropped = useRef<{ x: number; y: number } | null>(null);
  const settling = useRef<Animation | null>(null);
  /** The card has been reported to the other monitors and not yet taken back. */
  const carrying = useRef(false);
  const release = () => {
    if (!carrying.current) return;
    carrying.current = false;
    onCarry?.(null);
  };

  useLayoutEffect(() => {
    const from = dropped.current;
    dropped.current = null;
    if (!from || (from.x === placement.x && from.y === placement.y)) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    settling.current = card.current?.animate?.([{ transform: `translate(${from.x - placement.x}px, ${from.y - placement.y}px)` }, { transform: 'none' }], SETTLE) ?? null;
  }, [placement.x, placement.y]);

  const begin = (mode: Gesture['mode']) => (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // A card still sliding home can be grabbed: the owner's hand always wins over the settle.
    settling.current?.cancel();
    start.current = { mode, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 };
    setGesture(start.current);
  };
  const track = (event: PointerEvent<HTMLElement>) => {
    const g = start.current;
    if (!g) return;
    const next = { ...g, dx: event.clientX - g.startX, dy: event.clientY - g.startY };
    start.current = next;
    setGesture(next);
    if (next.mode !== 'move' || !onCarry) return;
    // Past this window's edge, the monitor it reaches draws the rest of it. The window's place on the screen is the
    // pointer's screen point less its window point.
    const x = placement.x + next.dx;
    const y = placement.y + next.dy;
    if (x < 0 || y < 0 || x + placement.w > window.innerWidth || y + placement.h > window.innerHeight) {
      carrying.current = true;
      onCarry({ x: event.screenX - event.clientX + x, y: event.screenY - event.clientY + y, w: placement.w, h: placement.h });
    } else release();
  };
  /** Nothing is saved until the pointer lifts. */
  const finish = (event: PointerEvent<HTMLElement>) => {
    const g = start.current;
    if (!g) return;
    start.current = null;
    setGesture(null);
    release();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    if (g.mode === 'move') {
      dropped.current = { x: placement.x + dx, y: placement.y + dy };
      onMove(dropped.current, { screenX: event.screenX, screenY: event.screenY });
    } else onMove(resized(placement, g.mode, dx, dy));
  };
  const nudge = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[event.key];
    if (!by) return;
    event.preventDefault();
    onMove({ x: placement.x + by[0], y: placement.y + by[1] });
  };

  const moving = gesture?.mode === 'move' ? gesture : null;
  const box = gesture && gesture.mode !== 'move' ? resized(placement, gesture.mode, gesture.dx, gesture.dy) : placement;
  const grab = (mode: Gesture['mode']) => ({
    onPointerDown: begin(mode),
    onPointerMove: track,
    onPointerUp: finish,
    onPointerCancel: () => { start.current = null; setGesture(null); release(); },
  });

  return (
    <article
      ref={card}
      className="canvas-widget"
      {...{ [CANVAS_HIT_ATTR]: '' }}
      data-widget-id={id}
      // The card the owner touches is the one "this" means to Morf next (widget-runtime/context.ts).
      onPointerDownCapture={() => report(id)}
      data-dragging={gesture || carried ? '' : undefined}
      data-carried={carried || undefined}
      data-hover={hover || undefined}
      data-fresh={fresh || undefined}
      data-pinned={pinned || undefined}
      data-look={look}
      data-tone={tone}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, transform: moving ? `translate(${moving.dx}px, ${moving.dy}px) ${LIFT}` : carried ? LIFT : undefined, ['--i' as string]: order }}
    >
      {editing ? (
        <button
          type="button"
          className="canvas-widget__grip"
          data-grip="move"
          aria-label={`Move ${title}`}
          {...grab('move')}
          onKeyDown={nudge}
        >
          <span aria-hidden="true">⠿</span>
        </button>
      ) : null}
      {editing && onPin ? (
        <button type="button" className="canvas-widget__pin" data-pin aria-pressed={Boolean(pinned)} aria-label={pinned ? `Unpin ${title}` : `Pin ${title}`} title={pinned ? 'Pinned: kept here' : 'Pin it here'} onClick={onPin}>
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 1.5l3 3-2 1.2-1.6 1.6.3 2.2L6 10.7 4.3 9 1.8 11.5 1.5 10.2 3 7.7 1.3 6l1.2-1.2 2.2.3L6.3 3.5z" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" /></svg>
        </button>
      ) : null}
      {editing && onRemove && !pinned ? (
        // A 28pt target around a small grey badge, as a Mac's widgets have; it sits above every grip and edge.
        <button type="button" className="canvas-widget__remove" data-remove aria-label={`Remove ${title}`} title={`Remove ${title}`} onClick={onRemove}>
          <span className="canvas-widget__remove-badge" aria-hidden="true">
            <svg width="8" height="8" viewBox="0 0 8 8"><path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </span>
        </button>
      ) : null}
      <div ref={body} className="canvas-widget__body" inert={editing || undefined}>{children}</div>
      {editing ? <span className="canvas-widget__handle" data-grip="move" aria-hidden="true" {...grab('move')} /> : null}
      {editing && EDGES.map((edge) => (
        <span key={edge} className={edge === 'se' ? 'canvas-widget__resize' : `canvas-widget__edge canvas-widget__edge--${edge}`} data-grip="resize" data-edge={edge} aria-hidden="true" {...grab(edge)} />
      ))}
    </article>
  );
}
