// @ts-nocheck
/**
 * A full-bleed WebGL background for Home. One canvas, one triangle, one fragment shader chosen from
 * lib/home-backgrounds.ts. It is fixed in place (it does not follow the pointer), pauses while it is
 * off screen or the window is hidden or in the background, stays still under reduced motion, and quietly draws nothing if
 * the GPU will not give it a context.
 */
import { GradientWave } from './GradientWave';
import { MeshGradient } from './MeshGradient';
import { useEffect, useRef, useState } from 'react';

import { backgroundDef, PALETTES, VERTEX_SHADER, type BackgroundId, type ShaderPalette } from '../../lib/home-backgrounds';
import './shader-background.css';

const SPEED = 0.72;
const DISTORTION = 0.6;
const SCALE = 0.92;
/** Render at most this many device pixels per CSS pixel: a backdrop does not need to be sharp. */
const MAX_PIXEL_RATIO = 1.25;
/** And at most this many pixels in all, so a wide window does not multiply the shader's cost. */
const MAX_PIXELS = 520_000;
/**
 * Nor every display frame: drawn at the panel's rate, the ray-marched Asteroids wallpaper held an
 * M1 Max GPU above 90% and lagged the whole machine. Between frames it sleeps on a timer, not rAF.
 */
const FRAME_MS = 1000 / 30;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function link(gl: WebGLRenderingContext, fragment: string): WebGLProgram | null {
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

const isDark = () => document.documentElement.dataset.mode === 'dark';

function useTheme(): 'dark' | 'light' {
  const [mode, setMode] = useState<'dark' | 'light'>(() => (isDark() ? 'dark' : 'light'));
  useEffect(() => {
    const read = () => setMode(isDark() ? 'dark' : 'light');
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
    return () => observer.disconnect();
  }, []);
  return mode;
}

function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce');
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const read = () => setReduce(media.matches || document.documentElement.dataset.motion === 'reduce');
    media.addEventListener('change', read);
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      media.removeEventListener('change', read);
      observer.disconnect();
    };
  }, []);
  return reduce;
}

/** `fragment` draws a shader other than a Home backdrop (the top card's wallpapers); `className` places it. */
function FragmentBackground({ id, fragment: own, className, palette: themed }: { id: BackgroundId; fragment?: string | null; className?: string; palette?: ShaderPalette | null }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mode = useTheme();
  const reduceMotion = useReducedMotion();
  const palette = themed ?? PALETTES[mode];
  const live = useRef({ palette, reduceMotion });
  const poke = useRef<() => void>(() => undefined);
  const [failed, setFailed] = useState(false);
  const fragment = own !== undefined ? own : backgroundDef(id).fragment;

  useEffect(() => {
    live.current = { palette, reduceMotion };
    poke.current();
  }, [palette, reduceMotion]);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas || !fragment) return undefined;
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power', preserveDrawingBuffer: false, stencil: false });
    const program = gl ? link(gl, fragment) : null;
    const buffer = gl?.createBuffer() ?? null;
    if (!gl || !program || !buffer) {
      setFailed(true);
      return undefined;
    }
    setFailed(false);

    const at = (name: string) => gl.getUniformLocation(program, name);
    const u = { res: at('u_resolution'), pointer: at('u_pointer'), strength: at('u_pointer_strength'), time: at('u_time'), distortion: at('u_distortion'), scale: at('u_scale'), dpr: at('u_dpr'), base: at('u_base'), metal: at('u_metal'), highlight: at('u_highlight') };
    const position = gl.getAttribLocation(program, 'a_position');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    let frame: number | undefined;
    let wake: number | undefined;
    let drawnAt = 0;
    let elapsed = 0;
    let last = performance.now();
    let onScreen = true;
    // Hidden, or another app in front: nobody is looking, so hold the last frame.
    const active = () => !document.hidden && document.hasFocus();
    let windowVisible = active();

    const next = () => {
      const wait = FRAME_MS - (performance.now() - drawnAt);
      if (wait <= 1) frame = requestAnimationFrame(draw);
      else
        wake = window.setTimeout(() => {
          wake = undefined;
          frame = requestAnimationFrame(draw);
        }, wait);
    };
    const draw = (now: number) => {
      frame = undefined;
      drawnAt = performance.now();
      const { palette: pal, reduceMotion: still } = live.current;
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.05);
      last = now;
      if (!still) elapsed += dt * SPEED;

      const rect = root.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO, Math.sqrt(MAX_PIXELS / Math.max(1, rect.width * rect.height)));
      const w = Math.max(1, Math.round(rect.width * ratio));
      const h = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.uniform2f(u.res, w, h);
      gl.uniform2f(u.pointer, 0.5, 0.5);
      gl.uniform1f(u.strength, 0);
      gl.uniform1f(u.time, elapsed);
      gl.uniform1f(u.distortion, DISTORTION);
      gl.uniform1f(u.scale, SCALE);
      gl.uniform1f(u.dpr, ratio);
      gl.uniform3fv(u.base, pal.base as unknown as number[]);
      gl.uniform3fv(u.metal, pal.metal as unknown as number[]);
      gl.uniform3fv(u.highlight, pal.highlight as unknown as number[]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (onScreen && windowVisible && !still) next();
    };
    const invalidate = () => {
      if (frame !== undefined || wake !== undefined || !onScreen || !windowVisible) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };
    const stop = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (wake !== undefined) window.clearTimeout(wake);
      frame = undefined;
      wake = undefined;
    };

    const visibility = () => {
      windowVisible = active();
      if (windowVisible) invalidate();
      else stop();
    };
    const lost = (e: Event) => {
      e.preventDefault();
      stop();
      setFailed(true);
    };

    const resizeObserver = new ResizeObserver(invalidate);
    const intersection = new IntersectionObserver(([entry]) => {
      onScreen = Boolean(entry?.isIntersecting);
      if (onScreen) invalidate();
      else stop();
    });
    resizeObserver.observe(root);
    intersection.observe(root);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', visibility);
    window.addEventListener('blur', visibility);
    canvas.addEventListener('webglcontextlost', lost);
    poke.current = invalidate;
    invalidate();

    return () => {
      stop();
      resizeObserver.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', visibility);
      window.removeEventListener('blur', visibility);
      canvas.removeEventListener('webglcontextlost', lost);
      poke.current = () => undefined;
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [fragment]);

  if (!fragment || failed) return null;
  return (
    <div ref={rootRef} className={`shader-bg ${className ?? ''}`} data-shader={id} aria-hidden="true">
      <canvas ref={canvasRef} className="shader-bg__canvas" />
    </div>
  );
}

/** Every background but the wave is one fragment shader; the wave has its own renderer. */
export function ShaderBackground(props: Parameters<typeof FragmentBackground>[0]) {
  const reduceMotion = useReducedMotion();
  if (props.id === 'mesh-gradient' && props.fragment === undefined) return <div className={`shader-bg ${props.className ?? ''}`} aria-hidden="true"><MeshGradient playing={!reduceMotion} /></div>;
  if (props.id === 'gradient-wave' && props.fragment === undefined) return <div className={`shader-bg ${props.className ?? ''}`} aria-hidden="true"><GradientWave playing={!reduceMotion} /></div>;
  return <FragmentBackground {...props} />;
}
