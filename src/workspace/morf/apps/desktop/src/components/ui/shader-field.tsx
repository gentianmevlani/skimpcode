// @ts-nocheck
/**
 * Shader Field: the WebGL2 runner for the top card's shader backgrounds (lib/hero-shaders.ts: Aurora, Liquid, Nebula and
 * Silk). They are soft fields, so it renders at no more than one device pixel per CSS pixel and 30 frames a second. It
 * draws nothing off screen, in a hidden tab or while another app is in front, holds one still frame under reduced motion, and rebuilds a lost GPU
 * context. The box shows the shader's CSS gradient until the first frame fades in, and keeps it where WebGL2 is missing.
 */
import { useEffect, useRef } from 'react';

import { SHADER_FALLBACKS, SHADER_FIELD_VERT, shaderFieldFragment, type ShaderFieldId } from '../../lib/hero-shaders';

import './shader-field.css';

/** Most pixels shaded per frame; past this the canvas renders softer. */
const MAX_PIXELS = 1_000_000;
const FRAME = 1 / 30;
/** Where the clock starts, so the first frame (and the reduced-motion still) is already well under way. */
const START = 20;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    console.error('ShaderField:', gl.getShaderInfoLog(s));
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function link(gl: WebGL2RenderingContext, id: ShaderFieldId) {
  const vs = compile(gl, gl.VERTEX_SHADER, SHADER_FIELD_VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, shaderFieldFragment(id));
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    console.error('ShaderField:', gl.getProgramInfoLog(p));
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

export function ShaderField({ id, className }: { id: ShaderFieldId; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return undefined;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
    if (!gl) return undefined;

    let program: WebGLProgram | null = null;
    let uRes: WebGLUniformLocation | null = null;
    let uMouse: WebGLUniformLocation | null = null;
    let uTime: WebGLUniformLocation | null = null;
    // Runs at startup and again after a lost context comes back blank.
    const build = () => {
      program = link(gl, id);
      if (!program) return false;
      gl.useProgram(program);
      uRes = gl.getUniformLocation(program, 'uRes');
      uMouse = gl.getUniformLocation(program, 'uMouse');
      uTime = gl.getUniformLocation(program, 'uTime');
      return true;
    };
    if (!build()) return undefined;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const mouse = { x: 0.5, y: 0.5 };
    const target = { x: 0.5, y: 0.5 };
    let clock = START;
    let last = 0;
    let since = 0;
    let raf = 0;
    let onScreen = true;
    let lost = false;
    let gone = false;

    const visible = () => onScreen && document.visibilityState !== 'hidden' && document.hasFocus();

    const draw = () => {
      if (!program || lost || gone) return;
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform2f(uMouse, mouse.x, mouse.y);
      gl.uniform1f(uTime, clock);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.dataset.drawn = '';
    };

    const tick = (now: number) => {
      raf = 0;
      if (lost || gone || !visible() || reduce.matches) return;
      since += Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      if (since >= FRAME) {
        clock += since;
        // Frame-rate independent easing toward the pointer.
        const k = 1 - Math.exp(-since * 3);
        mouse.x += (target.x - mouse.x) * k;
        mouse.y += (target.y - mouse.y) * k;
        since = 0;
        draw();
      }
      raf = requestAnimationFrame(tick);
    };

    function wake() {
      if (raf || lost || gone || !visible()) return;
      if (reduce.matches) {
        draw();
        return;
      }
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }

    // Returns true when the backing store changed, which clears it.
    const resize = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (w <= 0 || h <= 0) return false;
      const ratio = Math.min(window.devicePixelRatio || 1, 1, Math.sqrt(MAX_PIXELS / (w * h)));
      const width = Math.max(1, Math.floor(w * ratio));
      const height = Math.max(1, Math.floor(h * ratio));
      if (width === canvas.width && height === canvas.height) return false;
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
      return true;
    };

    // Draw at once after a resize: waiting for the next frame would show it blank for one.
    const ro = new ResizeObserver(() => {
      if (resize()) draw();
      wake();
    });
    ro.observe(box);
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      wake();
    });
    io.observe(box);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    reduce.addEventListener('change', wake);

    const onMove = (e: PointerEvent) => {
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = (e.clientX - rect.left) / rect.width;
      const y = 1 - (e.clientY - rect.top) / rect.height;
      const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
      target.x = inside ? x : 0.5;
      target.y = inside ? y : 0.5;
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    // Without preventDefault the browser never restores a lost context.
    const onLost = (e: Event) => {
      e.preventDefault();
      lost = true;
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onRestored = () => {
      if (gone || !build()) return;
      lost = false;
      gl.viewport(0, 0, canvas.width, canvas.height);
      draw();
      wake();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    resize();
    draw();
    wake();

    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      reduce.removeEventListener('change', wake);
      window.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      gl.deleteProgram(program);
      // Free the GPU context once the canvas has left the page; browsers cap live contexts at about 16. A canvas still in
      // the page (a React Strict Mode replay) keeps it, so the next run can reuse it.
      const lose = gl.getExtension('WEBGL_lose_context');
      queueMicrotask(() => {
        if (!canvas.isConnected && !gl.isContextLost()) lose?.loseContext();
      });
    };
  }, [id]);

  return (
    <div ref={boxRef} data-slot="shader-field" aria-hidden className={className ? `shader-field ${className}` : 'shader-field'} style={{ background: SHADER_FALLBACKS[id] }}>
      <canvas ref={canvasRef} className="shader-field__canvas" />
    </div>
  );
}
