/* Theme-colored procedural lightning border for the Skimmer prompt box (conversation + Home card). */
import { useEffect, useRef } from 'react';

function hash(i: number): number {
  let n = i | 0;
  n = (n << 13) ^ n;
  return 1 - ((n * (n * n * 15731 + 789221) + 1376312589) & 0x7fffffff) / 1073741824;
}

function vnoise(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
}

function fbm(x: number): number {
  return (vnoise(x) + 0.5 * vnoise(x * 2.17 + 31.4) + 0.25 * vnoise(x * 4.9 + 11.7)) / 1.75;
}

interface PerimeterPoint {
  readonly x: number;
  readonly y: number;
  readonly b: number;
}

/** Samples a rounded-rectangle perimeter with inward normal and fBm electric displacement. */
function samplePerimeter(
  w: number,
  h: number,
  radius: number,
  inset: number,
  seed: number,
  t: number,
  amp: number,
  speed: number,
  phase: number,
): PerimeterPoint[] {
  const r = Math.max(0, Math.min(radius, w / 2 - 1, h / 2 - 1));
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = 0.5 * Math.PI * r;
  const L = 2 * (sw + sh) + 4 * arc;
  if (L <= 0) return [];
  const n = Math.max(36, Math.ceil(L / 6));
  const pts: PerimeterPoint[] = [];

  // Segments clockwise: top edge, top-right arc, right edge, bottom-right arc, bottom edge, bottom-left arc, left edge, top-left arc
  const seg1 = sw;
  const seg2 = seg1 + arc;
  const seg3 = seg2 + sh;
  const seg4 = seg3 + arc;
  const seg5 = seg4 + sw;
  const seg6 = seg5 + arc;
  const seg7 = seg6 + sh;

  for (let k = 0; k <= n; k++) {
    const s = (k / n) * L;
    let x: number;
    let y: number;
    let nx: number;
    let ny: number;

    if (s <= seg1) {
      x = r + s;
      y = 0;
      nx = 0;
      ny = 1;
    } else if (s <= seg2 && r > 0) {
      const a = -Math.PI / 2 + ((s - seg1) / arc) * (Math.PI / 2);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      x = w - r + ca * r;
      y = r + sa * r;
      nx = -ca;
      ny = -sa;
    } else if (s <= seg3) {
      x = w;
      y = r + (s - seg2);
      nx = -1;
      ny = 0;
    } else if (s <= seg4 && r > 0) {
      const a = ((s - seg3) / arc) * (Math.PI / 2);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      x = w - r + ca * r;
      y = h - r + sa * r;
      nx = -ca;
      ny = -sa;
    } else if (s <= seg5) {
      x = w - r - (s - seg4);
      y = h;
      nx = 0;
      ny = -1;
    } else if (s <= seg6 && r > 0) {
      const a = Math.PI / 2 + ((s - seg5) / arc) * (Math.PI / 2);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      x = r + ca * r;
      y = h - r + sa * r;
      nx = -ca;
      ny = -sa;
    } else if (s <= seg7) {
      x = 0;
      y = h - r - (s - seg6);
      nx = 1;
      ny = 0;
    } else if (r > 0) {
      const a = Math.PI + ((s - seg7) / arc) * (Math.PI / 2);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      x = r + ca * r;
      y = r + sa * r;
      nx = -ca;
      ny = -sa;
    } else {
      x = r;
      y = 0;
      nx = 0;
      ny = 1;
    }

    const f = fbm(s * 0.12 + phase + seed - t * speed * 1.6) + 0.6 * fbm(s * 0.31 + phase * 2 + seed + t * speed * 2.4);
    const d = inset + amp * 0.42 * f;
    pts.push({
      x: x + nx * d,
      y: y + ny * d,
      b: fbm(s * 0.05 - t * speed * 2.3 + seed * 1.7 + phase),
    });
  }
  return pts;
}

function strokePath(
  ctx: CanvasRenderingContext2D,
  pts: readonly PerimeterPoint[],
  width: number,
  color: string,
  blur: number,
  shadow: string,
) {
  if (!pts.length) return;
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.shadowBlur = blur;
  ctx.shadowColor = shadow;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  ctx.stroke();
}

export interface LightningBorderProps {
  readonly amplitude?: number;
  readonly speed?: number;
  readonly glow?: number;
  readonly thickness?: number;
  readonly inset?: number;
  readonly blink?: number;
  readonly seed?: number;
  /** Increment to trigger an electric surge flash (e.g. when sending a prompt). */
  readonly flashKey?: number;
}

export function LightningBorder({
  amplitude = 3.5,
  speed = 1,
  glow = 12,
  thickness = 1,
  inset = 3.5,
  blink = 0,
  seed = 0,
  flashKey = 0,
}: LightningBorderProps) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const flashStartRef = useRef<number | undefined>(undefined);

  const startLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (flashKey > 0) {
      flashStartRef.current = performance.now() / 1000;
      startLoopRef.current?.();
    }
  }, [flashKey]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const context = ctx;

    let w = 0;
    let h = 0;
    let radius = 14;
    let dpr = 1;
    let visible = true;
    let lastTs = 0;
    let raf = 0;

    const reducedMotion = () =>
      Boolean(host.closest('.v4-reduce-motion')) ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    let accent = '#68dfed';
    const draw = (time: number) => {
      if (w < 8 || h < 8) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.globalCompositeOperation = 'source-over';
      context.shadowBlur = 0;

      context.clearRect(0, 0, w, h);
      let flick = 0.82 + 0.18 * fbm(time * 6 + seed);
      if (blink > 0.05) {
        const p = (time + seed) % blink;
        if (p < 0.09) flick *= 0.08;
        else if (p < 0.16) flick *= 0.7;
        else if (p < 0.24) flick *= 0.15;
        else if (p < 0.34) flick *= 0.85;
      }
      const flashStart = flashStartRef.current;
      if (flashStart !== undefined) {
        const q = time - flashStart;
        if (q >= 0 && q < 0.32) {
          if (q < 0.08) flick *= 2.6;
          else if (q < 0.17) flick *= 0.12;
          else if (q < 0.25) flick *= 1.5;
          else flick *= 0.9;
        }
      }

      const main = samplePerimeter(w, h, radius, inset, seed, time, amplitude, speed, 0);
      context.globalAlpha = Math.min(1, flick * 0.55);
      strokePath(context, main, 1.5 * thickness, accent, glow, accent);
      context.globalAlpha = Math.min(1, flick);
      context.lineWidth = thickness;
      context.shadowBlur = Math.max(3, glow * 0.4);
      context.shadowColor = accent;
      let run = false;
      context.beginPath();
      for (let i = 0; i < main.length; i++) {
        const p = main[i]!;
        if (p.b > 0.28) {
          if (!run) {
            context.moveTo(p.x, p.y);
            run = true;
          } else {
            context.lineTo(p.x, p.y);
          }
        } else if (run) {
          run = false;
        }
      }
      context.strokeStyle = accent;
      context.stroke();
      context.shadowBlur = 0;
    };

    const FLASH_DURATION_S = 0.7;
    const stopLoop = () => {
      clearCanvas();
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const isFlashing = (nowS: number) =>
      flashStartRef.current !== undefined && nowS - flashStartRef.current < FLASH_DURATION_S;
    const startLoop = () => {
      if (raf || !visible || document.hidden || reducedMotion()) return;
      if (!isFlashing(performance.now() / 1000)) return;
      accent = getComputedStyle(host).getPropertyValue('--skimmer').trim() || '#68dfed';
      raf = window.requestAnimationFrame(loop);
    };
    startLoopRef.current = startLoop;

    const clearCanvas = () => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
    };
    const resize = () => {
      const rect = host.getBoundingClientRect();
      w = Math.max(0, Math.round(rect.width));
      h = Math.max(0, Math.round(rect.height));
      const parentRadius = parseFloat(window.getComputedStyle(host.parentElement ?? host).borderTopLeftRadius);
      radius = Number.isFinite(parentRadius) ? parentRadius : 14;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      if (!reducedMotion() && isFlashing(performance.now() / 1000)) draw(performance.now() / 1000);
      else clearCanvas();
    };

    const loop = (ts: number) => {
      raf = 0;
      if (!visible || document.hidden || reducedMotion()) { clearCanvas(); return; }
      const nowS = ts / 1000;
      if (!isFlashing(nowS)) {
        flashStartRef.current = undefined;
        clearCanvas();
        return;
      }
      if (ts - lastTs >= 33) {
        lastTs = ts;
        draw(nowS);
      }
      raf = window.requestAnimationFrame(loop);
    };

    resize();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          visible = entries[0]?.isIntersecting ?? true;
          if (!visible) stopLoop();
          else startLoop();
        })
      : null;
    io?.observe(host);

    const onVis = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener('visibilitychange', onVis);
    startLoop();

    return () => {
      startLoopRef.current = null;
      stopLoop();
      document.removeEventListener('visibilitychange', onVis);
      ro?.disconnect();
      io?.disconnect();
    };
  }, [amplitude, blink, glow, inset, seed, speed, thickness]);

  return (
    <span ref={hostRef} className="v4-skimmer-lightning" aria-hidden="true" data-testid="skimmer-lightning">
      <canvas ref={canvasRef} />
    </span>
  );
}
