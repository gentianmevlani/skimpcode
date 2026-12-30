// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * The Canvas's background (owner, 2026-11-10: "grid background actually for canvas, make the mouse interaction more
 * subtle"): a grid of lines with a small node at every crossing, drawn on a 2D canvas behind the board. It is the
 * owner's kinetic grid, turned down: the lines lean a few points toward the pointer and take a little of the accent
 * near it, and a click sends one faint ring across them.
 *
 * Unlike the reference it belongs to the board: the grid pans and zooms with the camera, so a line stays under the
 * thing drawn on it and every crossing is a snap point. It takes its colours from the page (the text colour and the
 * accent), so it follows the look and light or dark. It draws only when something changes (the pointer, a ring, the
 * camera, the size, the look) and stops; with reduced motion it is a still grid.
 */
import { useEffect, useRef, type ReactElement } from 'react';

/** How far from the pointer the grid reacts, and how far a crossing moves at most, in points. */
export const INFLUENCE_RADIUS = 170;
export const MAX_WARP = 6;
/** How quickly the grid's own pointer catches up with the real one, per frame. */
const FOLLOW = 0.14;
/** A crossing every `MAJOR` snap steps; the cell is kept between these sizes on screen as the board zooms. */
const MAJOR = 3;
const CELL_MIN = 36;
const CELL_MAX = 110;
/** A click's ring: how fast it grows (points a second), how long it lasts, how far it pushes a crossing. */
const RING_SPEED = 380;
const RING_LIFE = 0.85;
const RING_PUSH = 5;
const RING_WIDTH = 48;

const LINE_ALPHA = 0.1;
const LINE_NEAR_ALPHA = 0.42;
const NODE_ALPHA = 0.2;
const NODE_RADIUS = 1.3;
const NODE_NEAR_RADIUS = 2.3;
const RING_ALPHA = 0.14;

interface Point { readonly x: number; readonly y: number }
interface Ring { readonly x: number; readonly y: number; readonly born: number }

/** The cell on screen for a snap step of `gap` points: `MAJOR` steps, doubled or halved until it is a comfortable size. */
export function cellFor(gap: number): number {
  let cell = Math.max(0.01, gap) * MAJOR;
  while (cell < CELL_MIN) cell *= 2;
  while (cell > CELL_MAX) cell /= 2;
  return cell;
}

/** Where the first line at or before 0 sits, for a grid whose origin is at `origin`. */
export const firstLine = (origin: number, cell: number): number => ((origin % cell) + cell) % cell - cell;

/**
 * How much a crossing at `at` leans toward the pointer: nothing at the pointer itself and at the edge of its reach,
 * most in between, and never more than MAX_WARP. Returns the moved point and how near it is (0 to 1).
 */
export function lean(at: Point, pointer: Point | null): { readonly to: Point; readonly near: number } {
  if (!pointer) return { to: at, near: 0 };
  const dx = at.x - pointer.x;
  const dy = at.y - pointer.y;
  const distance = Math.hypot(dx, dy);
  if (distance >= INFLUENCE_RADIUS) return { to: at, near: 0 };
  const near = 1 - distance / INFLUENCE_RADIUS;
  if (distance < 0.5) return { to: at, near };
  const amount = near * near * Math.min(1, distance / 60) * MAX_WARP;
  return { to: { x: at.x - (dx / distance) * amount, y: at.y - (dy / distance) * amount }, near };
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';

export interface KineticGridProps {
  /** One snap step on screen, in points (the board's 20, times its zoom). */
  readonly gap: number;
  /** Where the board's origin is on screen. */
  readonly x: number;
  readonly y: number;
  /** True while a drawing tool is in hand: a click then draws, and sends no ring. */
  readonly quiet?: boolean;
}

export function KineticGrid({ gap, x, y, quiet = false }: KineticGridProps): ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef({ gap, x, y, quiet });
  view.current = { gap, x, y, quiet };
  /** Asks for a frame; set by the effect, a no-op until it runs. */
  const wake = useRef<() => void>(() => undefined);

  useEffect(() => {
    const el = canvas.current;
    const host = el?.parentElement;
    const ctx = el?.getContext('2d');
    if (!el || !host || !ctx) return undefined;

    let width = 0;
    let height = 0;
    let frame = 0;
    let ink = 'currentColor';
    let accent = 'currentColor';
    let still = reducedMotion();
    /** The real pointer, and the grid's own, which follows it. Null while the pointer is off the board. */
    let target: Point | null = null;
    let pointer: Point | null = null;
    let rings: Ring[] = [];

    const colours = () => {
      const style = getComputedStyle(el);
      ink = style.color;
      accent = style.accentColor && style.accentColor !== 'auto' ? style.accentColor : style.color;
      still = reducedMotion();
    };

    const size = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      width = host.clientWidth;
      height = host.clientHeight;
      el.width = Math.round(width * ratio);
      el.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const draw = (now: number): boolean => {
      const { gap: step, x: ox, y: oy } = view.current;
      const cell = cellFor(step);
      rings = rings.filter((ring) => (now - ring.born) / 1000 < RING_LIFE);
      const at = still ? null : pointer;

      const moved = (px: number, py: number) => {
        let { to, near } = lean({ x: px, y: py }, at);
        for (const ring of rings) {
          const age = (now - ring.born) / 1000;
          const rx = to.x - ring.x;
          const ry = to.y - ring.y;
          const d = Math.hypot(rx, ry);
          const off = d - age * RING_SPEED;
          if (d > 0.5 && Math.abs(off) < RING_WIDTH) {
            const push = (1 - Math.abs(off) / RING_WIDTH) * (1 - age / RING_LIFE) * RING_PUSH * (off < 0 ? 1 : -1);
            to = { x: to.x + (rx / d) * push, y: to.y + (ry / d) * push };
          }
        }
        return { to, near };
      };

      const x0 = firstLine(ox, cell);
      const y0 = firstLine(oy, cell);
      const cols = Math.ceil((width - x0) / cell) + 2;
      const rows = Math.ceil((height - y0) / cell) + 2;
      const points: { to: Point; near: number }[][] = [];
      for (let r = 0; r < rows; r++) {
        const row: { to: Point; near: number }[] = [];
        for (let c = 0; c < cols; c++) row.push(moved(x0 + c * cell, y0 + r * cell));
        points.push(row);
      }

      ctx.clearRect(0, 0, width, height);
      // Every line at rest, in one stroke.
      ctx.beginPath();
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const p = points[r]![c]!.to; if (c === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); }
      for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) { const p = points[r]![c]!.to; if (r === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); }
      ctx.strokeStyle = ink;
      ctx.globalAlpha = LINE_ALPHA;
      ctx.lineWidth = 1;
      ctx.stroke();
      // Every crossing at rest, in one fill.
      ctx.beginPath();
      for (const row of points) for (const { to } of row) { ctx.moveTo(to.x + NODE_RADIUS, to.y); ctx.arc(to.x, to.y, NODE_RADIUS, 0, Math.PI * 2); }
      ctx.fillStyle = ink;
      ctx.globalAlpha = NODE_ALPHA;
      ctx.fill();

      // Near the pointer: a little of the accent on the lines and the crossings, fading out with distance.
      if (at) {
        ctx.strokeStyle = accent;
        ctx.fillStyle = accent;
        const segment = (a: { to: Point; near: number }, b: { to: Point; near: number }) => {
          const t = smooth((a.near + b.near) / 2);
          if (t <= 0.01) return;
          ctx.globalAlpha = t * LINE_NEAR_ALPHA;
          ctx.lineWidth = 1 + t * 0.4;
          ctx.beginPath();
          ctx.moveTo(a.to.x, a.to.y);
          ctx.lineTo(b.to.x, b.to.y);
          ctx.stroke();
        };
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const here = points[r]![c]!;
            if (c + 1 < cols) segment(here, points[r]![c + 1]!);
            if (r + 1 < rows) segment(here, points[r + 1]![c]!);
            const t = smooth(here.near);
            if (t > 0.01) {
              ctx.globalAlpha = t * 0.9;
              ctx.beginPath();
              ctx.arc(here.to.x, here.to.y, NODE_RADIUS + (NODE_NEAR_RADIUS - NODE_RADIUS) * t, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }

      // A click's ring.
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      for (const ring of rings) {
        const age = (now - ring.born) / 1000;
        ctx.globalAlpha = (1 - age / RING_LIFE) * RING_ALPHA;
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, Math.max(0, age * RING_SPEED), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      return rings.length > 0;
    };

    const tick = (now: number) => {
      frame = 0;
      // The grid's pointer eases toward the real one; once it is there, and no ring is left, drawing stops.
      let settling = false;
      if (target && pointer) {
        pointer = { x: pointer.x + (target.x - pointer.x) * FOLLOW, y: pointer.y + (target.y - pointer.y) * FOLLOW };
        settling = Math.hypot(target.x - pointer.x, target.y - pointer.y) > 0.3;
        if (!settling) pointer = target;
      } else pointer = target;
      const ringing = draw(now);
      if (!still && (settling || ringing)) frame = requestAnimationFrame(tick);
    };
    const ask = () => { if (!frame) frame = requestAnimationFrame(tick); };
    wake.current = ask;

    const local = (event: PointerEvent): Point => { const box = host.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
    // Heard on the window, not the board: the toolbar sits over the board, and the grid under it still follows the pointer.
    const onMove = (event: PointerEvent) => {
      if (still || event.pointerType === 'touch') return;
      const at = local(event);
      const inside = at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height;
      if (!inside && !target) return;
      target = inside ? at : null;
      if (inside && !pointer) pointer = at;
      ask();
    };
    const onLeave = () => { if (target) { target = null; ask(); } };
    const onDown = (event: PointerEvent) => {
      if (still || view.current.quiet || event.button !== 0) return;
      rings = [...rings.slice(-2), { ...local(event), born: performance.now() }];
      ask();
    };
    const restyle = () => { colours(); ask(); };

    colours();
    size();
    ask();
    const resized = new ResizeObserver(() => { size(); ask(); });
    resized.observe(host);
    const looked = new MutationObserver(restyle);
    looked.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-motion', 'data-theme'] });
    const shell = host.closest('[data-desk-look]');
    if (shell) looked.observe(shell, { attributes: true, attributeFilter: ['data-desk-look', 'data-widget-style', 'data-glass', 'style'] });
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.addEventListener('change', restyle);
    window.addEventListener('pointermove', onMove);
    document.documentElement.addEventListener('pointerleave', onLeave);
    host.addEventListener('pointerdown', onDown);
    return () => {
      wake.current = () => undefined;
      if (frame) cancelAnimationFrame(frame);
      resized.disconnect();
      looked.disconnect();
      motion.removeEventListener('change', restyle);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointerdown', onDown);
    };
  }, []);

  // The camera moved: one frame in the new place.
  useEffect(() => { wake.current(); }, [gap, x, y]);

  return <canvas ref={canvas} className="cv-kgrid" aria-hidden="true" />;
}
