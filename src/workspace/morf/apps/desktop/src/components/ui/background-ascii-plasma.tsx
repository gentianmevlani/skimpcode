// @ts-nocheck
/**
 * GlyphTide: a full-bleed animated ASCII plasma field (owner, 2026-10-26: ported from the pasted shadcn component; its
 * Tailwind classes are in background-ascii-plasma.css). Three octaves of travelling sine waves (a slow swell, mid-frequency
 * interference bands, a fast fine ripple) sum into a scalar field, gamma-shaped for tonal depth, and mapped through a
 * density ramp to a monospace glyph grid. The pointer does not paint, it warps: at each cell the sample coordinate is
 * pushed away from the cursor, scaled by a decaying "energy" that rises as the pointer moves and relaxes over about 1.3 s,
 * so the field is pushed outward like a finger through liquid and settles back once the cursor stops. Canvas 2D, direct
 * rAF with no React state on the hot path, char and alpha-bucket buffers reused every frame.
 *
 * Pass 1's per-cell sample is the hot spot: fieldValue() is 7 Math.sin calls, and away from the cursor 6 of its 7 sine
 * arguments only ever depend on x, on y, on (x-y) or on (x+y) alone. So for the idle (unwarped) grid those terms are hoisted
 * into 1-D tables built once per frame and pass 1 becomes lookups and adds; only the xy cross term and the cells near the
 * cursor still call fieldValue(). Same operand order throughout, so output is bit-identical. Pass 2 walks only the lit
 * cells bucketed in pass 1.
 *
 * Changed from the paste: the pointer is read from the window (inside a card the canvas sits under the content and never
 * receives it), and the field pauses off screen.
 */
import { useEffect, useRef } from 'react';

import './background-ascii-plasma.css';

const RAMP = " .'`,:-=+*#%@";
const ALPHA_BUCKETS = 6;
const FIELD_SPEED = 1; // t units / s
const WARP_TAU = 1.3; // s: energy relaxation time constant
const WARP_RADIUS = 9; // grid cells: falloff sigma
const WARP_MAX = 3.2; // grid cells: max sample displacement
const ENERGY_GAIN = 0.09; // energy added per px/frame of pointer speed
const CURSOR_EASE = 0.15; // per-frame lerp toward raw pointer position

function fieldValue(x: number, y: number, t: number): number {
  // octave A: slow, low-frequency isotropic swell (the big drifting bands)
  const a = Math.sin(x * 0.045 + t * 0.16) + Math.sin(y * 0.05 - t * 0.12) + Math.sin((x - y) * 0.03 + t * 0.07);
  // octave B: mid frequency, travels at an angle to A, where the two wave sets cross into visible interference bands
  const b = Math.sin(x * 0.13 - t * 0.34) + Math.sin(y * 0.11 + t * 0.27);
  // octave C: fast fine ripple, small amplitude, keeps the surface alive up close
  const c = Math.sin(x * 0.29 + y * 0.24 + t * 0.85) + Math.sin((x + y) * 0.34 - t * 1.05);
  const v = a * 0.42 + b * 0.34 + c * 0.24;
  return v / 5 + 0.5; // rough-normalize to ~0..1
}

export interface GlyphTideProps {
  /** grid cell size in px */
  cellSize?: number;
  /** extra classes merged onto the rendered root element */
  className?: string;
}

export function GlyphTide({ cellSize = 12, className = '' }: GlyphTideProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let fg = 'currentColor';
    let cellW = cellSize;
    let cellH = cellSize;
    let cols = 0;
    let rows = 0;
    let dpr = 1;
    let charBuf = new Uint8Array(0);
    // per-bucket lists of lit cell indices, rebuilt each frame in pass 1 and walked once each in pass 2
    const bucketLists: number[][] = Array.from({ length: ALPHA_BUCKETS }, () => []);
    let sized = false;
    let ready = false;
    let onScreen = true;
    let disposed = false;
    let raf = 0;
    let last = 0;
    let t = 0;

    // 1-D sine tables for the idle-grid fast path in pass 1: sized on resize, refilled every frame in draw()
    let sinAx = new Float64Array(0); // sin(x*0.045 + t*0.16), indexed by gx
    let sinAy = new Float64Array(0); // sin(y*0.05 - t*0.12), indexed by gy
    let sinAxy = new Float64Array(0); // sin((x-y)*0.03 + t*0.07), indexed by (gx-gy)+rows-1
    let sinBx = new Float64Array(0); // sin(x*0.13 - t*0.34), indexed by gx
    let sinBy = new Float64Array(0); // sin(y*0.11 + t*0.27), indexed by gy
    let sinCxy = new Float64Array(0); // sin((x+y)*0.34 - t*1.05), indexed by gx+gy

    const cursor = { x: -1e5, y: -1e5, tx: -1e5, ty: -1e5, energy: 0 };

    const readTokens = () => {
      fg = getComputedStyle(canvas).color;
    };

    // Measured after fonts.ready: a fallback font's advance width would bake in the wrong grid ratio otherwise.
    const measureCell = (fontFamily: string) => {
      const off = document.createElement('canvas');
      const octx = off.getContext('2d');
      if (!octx) return;
      octx.font = `${cellSize}px ${fontFamily}`;
      cellW = Math.max(4, octx.measureText('MMMMMMMMMM').width / 10);
      cellH = cellSize; // control the row pitch directly: no inherited line-height
    };

    const resize = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (width < 2 || height < 2) {
        sized = false;
        return;
      }
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const fontFamily = getComputedStyle(canvas).fontFamily;
      measureCell(fontFamily);
      ctx.font = `${cellSize}px ${fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      cols = Math.max(1, Math.floor(width / cellW));
      rows = Math.max(1, Math.floor(height / cellH));
      charBuf = new Uint8Array(cols * rows);
      sinAx = new Float64Array(cols);
      sinBx = new Float64Array(cols);
      sinAy = new Float64Array(rows);
      sinBy = new Float64Array(rows);
      sinAxy = new Float64Array(cols + rows - 1);
      sinCxy = new Float64Array(cols + rows - 1);
      sized = true;
    };

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        resize();
        if (reduced) draw();
      }, 150);
    };

    const draw = () => {
      if (!sized) return;
      const w = cols * cellW;
      const h = rows * cellH;
      ctx.clearRect(0, 0, w, h);

      const cgx = cursor.x / cellW;
      const cgy = cursor.y / cellH;
      const r2 = WARP_RADIUS * WARP_RADIUS;
      const energy = cursor.energy;

      for (let b = 0; b < ALPHA_BUCKETS; b++) bucketLists[b]!.length = 0;

      // fill the 1-D tables for this frame's t, same operand order as fieldValue() so the idle-path sum is bit-identical
      const rowOff = rows - 1; // offset so (gx-gy) never indexes negative
      for (let gx = 0; gx < cols; gx++) {
        sinAx[gx] = Math.sin(gx * 0.045 + t * 0.16);
        sinBx[gx] = Math.sin(gx * 0.13 - t * 0.34);
      }
      for (let gy = 0; gy < rows; gy++) {
        sinAy[gy] = Math.sin(gy * 0.05 - t * 0.12);
        sinBy[gy] = Math.sin(gy * 0.11 + t * 0.27);
      }
      for (let n = 0; n < cols + rows - 1; n++) {
        sinAxy[n] = Math.sin((n - rowOff) * 0.03 + t * 0.07); // n-rowOff = gx-gy
        sinCxy[n] = Math.sin(n * 0.34 - t * 1.05); // n = gx+gy
      }

      let i = 0;
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++, i++) {
          let sx = gx;
          let sy = gy;
          let warped = false;
          if (energy > 0.002) {
            const dx = gx - cgx;
            const dy = gy - cgy;
            const d2 = dx * dx + dy * dy;
            if (d2 < r2 * 6) {
              const falloff = Math.exp(-d2 / r2);
              const push = energy * falloff * WARP_MAX;
              const dist = Math.sqrt(d2) || 1e-4;
              sx = gx + (dx / dist) * push;
              sy = gy + (dy / dist) * push;
              warped = true;
            }
          }
          let v: number;
          if (warped) {
            v = fieldValue(sx, sy, t);
          } else {
            // idle grid: gx/gy are integers, so every table lookup below is exactly the sine term it replaces
            const a = sinAx[gx]! + sinAy[gy]! + sinAxy[gx - gy + rowOff]!;
            const b = sinBx[gx]! + sinBy[gy]!;
            const c = Math.sin(gx * 0.29 + gy * 0.24 + t * 0.85) + sinCxy[gx + gy]!;
            v = (a * 0.42 + b * 0.34 + c * 0.24) / 5 + 0.5;
          }
          v = v < 0 ? 0 : v > 1 ? 1 : v;
          const lum = Math.pow(v, 1.6); // gamma: deepens the floor, crests pop
          const bucket = Math.min(ALPHA_BUCKETS - 1, Math.floor(lum * ALPHA_BUCKETS));
          const ci = Math.floor(lum * (RAMP.length - 1));
          charBuf[i] = ci; // ci === 0 is RAMP[0] === " ", skipped below
          if (ci !== 0) bucketLists[bucket]!.push(i);
        }
      }

      // pass 2 only walks the lit cells collected per bucket above
      ctx.fillStyle = fg;
      for (let b = 0; b < ALPHA_BUCKETS; b++) {
        const list = bucketLists[b]!;
        ctx.globalAlpha = 0.18 + (b / (ALPHA_BUCKETS - 1)) * 0.82;
        for (let k = 0; k < list.length; k++) {
          const idx = list[k]!;
          const gx = idx % cols;
          const gy = (idx - gx) / cols;
          ctx.fillText(RAMP[charBuf[idx]!]!, gx * cellW + cellW / 2, gy * cellH + cellH / 2);
        }
      }
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      raf = 0;
      if (disposed || document.hidden || !onScreen) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      t += dt * FIELD_SPEED;
      cursor.x += (cursor.tx - cursor.x) * CURSOR_EASE;
      cursor.y += (cursor.ty - cursor.y) * CURSOR_EASE;
      cursor.energy *= Math.exp(-dt / WARP_TAU);
      draw();
      raf = requestAnimationFrame(loop);
    };
    const wake = () => {
      if (raf || reduced || !ready || disposed || document.hidden || !onScreen) return;
      last = 0;
      raf = requestAnimationFrame(loop);
    };

    const onPointer = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const nx = e.clientX - rect.left;
      const ny = e.clientY - rect.top;
      if (nx < 0 || ny < 0 || nx > rect.width || ny > rect.height) {
        onLeave();
        return;
      }
      if (cursor.tx > -1e4) {
        const speed = Math.hypot(nx - cursor.tx, ny - cursor.ty);
        cursor.energy = Math.min(1, cursor.energy + speed * ENERGY_GAIN * 0.02);
      }
      cursor.tx = nx;
      cursor.ty = ny;
    };
    function onLeave() {
      cursor.tx = -1e5;
      cursor.ty = -1e5;
    }
    const onVis = () => wake();
    const mo = new MutationObserver(() => {
      readTokens();
      if (reduced) draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      wake();
    });
    io.observe(canvas);

    // rasterize only once the mono webfont is loaded: a fallback-font measurement would bake in the wrong cell aspect ratio
    document.fonts.ready.then(() => {
      if (disposed) return;
      readTokens();
      resize();
      ready = true;
      if (reduced) draw();
      else wake();
    });

    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointer, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', onVis);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (resizeTimer) clearTimeout(resizeTimer);
      mo.disconnect();
      io.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointer);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [cellSize]);

  return <canvas ref={canvasRef} aria-hidden className={className ? `glyph-tide ${className}` : 'glyph-tide'} />;
}

export default GlyphTide;
