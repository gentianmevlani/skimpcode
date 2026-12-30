/**
 * LightSpeed (owner's pasted example, 2026-11-14; shader by Matthias Hurrle, @atzedent): a WebGL2 light-speed tunnel.
 * Ported as given: same shaders, markup and classes (prefixed `tw:` for Morf's scoped Tailwind, src/visuals/tw.css).
 * Used by the time warp (src/replay/TimeWarp.tsx).
 */
import { useEffect, useRef, useState } from "react";

import "../tokens.css";

const DEFAULT_FRAG = `#version 300 es
precision highp float;
/*********
* made by Matthias Hurrle (@atzedent)
*/
out vec4 O;
uniform float time;
uniform vec2 resolution;

#define FC gl_FragCoord.xy
#define R  resolution
#define T  time
#define hue(a) (.6+.6*cos(6.3*(a)+vec3(0,83,21)))

float rnd(float a) {
  vec2 p = fract(a * vec2(12.9898, 78.233));
  p += dot(p, p*345.);
  return fract(p.x * p.y);
}
vec3 pattern(vec2 uv) {
  vec3 col = vec3(0.);
  for (float i=.0; i++<20.;) {
    float a = rnd(i);
    vec2 n = vec2(a, fract(a*34.56));
    vec2 p = sin(n*(T+7.) + T*.5);
    float d = dot(uv-p, uv-p);
    col += .00125/d * hue(dot(uv,uv) + i*.125 + T);
  }
  return col;
}
void main(void) {
  vec2 uv = (FC - .5 * R) / min(R.x, R.y);
  vec3 col = vec3(0.);
  float s = 2.4;
  float a = atan(uv.x, uv.y);
  float b = length(uv);
  uv = vec2(a * 5. / 6.28318, .05 / tan(b) + T);
  uv = fract(uv) - .5;
  col += pattern(uv * s);
  O = vec4(col, 1.);
}`;

/** Minimal passthrough vertex shader */
const DEFAULT_VERT = `#version 300 es
precision highp float;
in vec2 position;
void main(){
  gl_Position = vec4(position, 0.0, 1.0);
}`;

type Props = {
  /** Tailwind classes controlling size/layout. Defaults to fullscreen. */
  className?: string;
  /** Pause the animation. */
  paused?: boolean;
  /** Multiply time (1 = normal speed). */
  speed?: number;
  /** Override fragment shader if you want to experiment. */
  fragmentSource?: string;
  /** Optional: handle shader compile errors. */
  onShaderError?: (err: string) => void;
};

function LightSpeed({
  className = "tw:relative tw:w-screen tw:h-screen tw:bg-black tw:overflow-hidden",
  paused = false,
  speed = 1,
  fragmentSource = DEFAULT_FRAG,
  onShaderError,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const buffersRef = useRef<{ vbo: WebGLBuffer | null }>({ vbo: null });
  const uniformsRef = useRef<{ time?: WebGLUniformLocation; resolution?: WebGLUniformLocation }>({});
  const rafRef = useRef<number>(0);

  const [webglOk, setWebglOk] = useState(true);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const gl = (canvas.getContext("webgl2") as WebGL2RenderingContext) || null;

    if (!gl) {
      setWebglOk(false);
      return;
    }
    setWebglOk(true);
    glRef.current = gl;

    // --- helpers
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const info = gl.getShaderInfoLog(sh) || "Shader compile error";
        gl.deleteShader(sh);
        throw new Error(info);
      }
      return sh;
    };

    const link = (vs: WebGLShader, fs: WebGLShader) => {
      const prog = gl.createProgram()!;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const info = gl.getProgramInfoLog(prog) || "Program link error";
        gl.deleteProgram(prog);
        throw new Error(info);
      }
      return prog;
    };

    // try compile
    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;

    try {
      vs = compile(gl.VERTEX_SHADER, DEFAULT_VERT);
      fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
      prog = link(vs, fs);
    } catch (err: unknown) {
      onShaderError?.(String((err as Error)?.message || err));
      // fallback to default fragment if custom failed
      if (fragmentSource !== DEFAULT_FRAG) {
        try {
          fs = compile(gl.FRAGMENT_SHADER, DEFAULT_FRAG);
          prog = link(vs!, fs);
        } catch (err2: unknown) {
          onShaderError?.(String((err2 as Error)?.message || err2));
          setWebglOk(false);
          return;
        }
      } else {
        setWebglOk(false);
        return;
      }
    }

    programRef.current = prog;
    gl.useProgram(prog);

    // full-screen quad
    const vbo = gl.createBuffer();
    buffersRef.current.vbo = vbo;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const verts = new Float32Array([-1, 1, -1, -1, 1, 1, 1, -1]);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    const locPos = gl.getAttribLocation(prog, "position");
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    // uniforms
    uniformsRef.current.time = gl.getUniformLocation(prog, "time")!;
    uniformsRef.current.resolution = gl.getUniformLocation(prog, "resolution")!;

    // DPR-aware size
    const resize = () => {
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
      const cssW = canvas.clientWidth || canvas.parentElement?.clientWidth || window.innerWidth;
      const cssH = canvas.clientHeight || canvas.parentElement?.clientHeight || window.innerHeight;

      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniformsRef.current.resolution!, canvas.width, canvas.height);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    window.addEventListener("resize", resize);
    resize();

    // render loop
    const start = performance.now();
    const loop = (t: number) => {
      rafRef.current = requestAnimationFrame(loop);
      if (paused) return;

      const now = (t - start) * 0.001 * (speed || 1);
      gl.useProgram(programRef.current);
      gl.uniform1f(uniformsRef.current.time!, now);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    rafRef.current = requestAnimationFrame(loop);

    // cleanup
    return () => {
      cancelAnimationFrame(rafRef.current);
      ro.disconnect();
      window.removeEventListener("resize", resize);

      if (gl && programRef.current) {
        const p = programRef.current;
        const attachedShaders = gl.getAttachedShaders(p) || [];
        attachedShaders.forEach((s) => gl.deleteShader(s));
        gl.deleteProgram(p);
      }
      if (gl && buffersRef.current.vbo) {
        gl.deleteBuffer(buffersRef.current.vbo);
      }
    };
  }, [fragmentSource, paused, speed, onShaderError]);

  return (
    <div className={className}>
      {!webglOk && (
        <div className="tw:absolute tw:inset-0 tw:grid tw:place-items-center tw:text-center tw:text-neutral-200">
          <div className="tw:max-w-md tw:px-6">
            <h2 className="tw:text-xl tw:font-semibold tw:mb-2">WebGL not supported</h2>
            <p className="tw:text-sm tw:opacity-80">
              Your browser or device doesn’t support WebGL 2.0 or the shader failed to compile.
            </p>
          </div>
        </div>
      )}
      <canvas ref={canvasRef} className="tw:absolute tw:inset-0 tw:w-full tw:h-full tw:block" />
    </div>
  );
}

export { LightSpeed };
