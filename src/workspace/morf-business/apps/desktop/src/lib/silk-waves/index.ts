/**
 * Silk Waves as WebGL2 programs: each Shadertoy pass wrapped with the uniforms Shadertoy gives it (iResolution, iTime,
 * iTimeDelta, iFrame, iDate, iChannel0-3) and the Common block. The pass order and what each reads come from the
 * passes' own headers; components/ui/silk-waves-field.tsx runs them. MIT License; the notice is in passes.ts COMMON.
 */
import { BUFFER_A } from './buffer-a';
import { BUFFER_B, BUFFER_C, BUFFER_D, IMAGE } from './buffers-bcd-image';
import { COMMON } from './passes';

export type SilkPass = 'a' | 'b' | 'c' | 'd' | 'image';
const BODY: Readonly<Record<SilkPass, string>> = { a: BUFFER_A, b: BUFFER_B, c: BUFFER_C, d: BUFFER_D, image: IMAGE };

export const SILK_VERT = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export function silkFragment(pass: SilkPass): string {
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec3 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform int iFrame;
uniform vec4 iDate;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform sampler2D iChannel2;
uniform sampler2D iChannel3;
out vec4 shadertoyColor;
${COMMON}
${BODY[pass]}
void main() { mainImage(shadertoyColor, gl_FragCoord.xy); }
`;
}

/** Buffer A holds the cloth (rows 0-75), the mood (76) and the 2,048 flakes (77-172), 64 texels wide. */
export const SILK_A_SIZE = { width: 64, height: 176 } as const;
/** Buffer B: the 128 x 128 vertex table and the flakes' sprites at x 128-191, rows 0-191. */
export const SILK_B_SIZE = { width: 192, height: 192 } as const;

/** Common's own layout sums, for sizing Buffer C at a canvas size. */
export function silkLayout(width: number, height: number) {
  const slots = height >= 300 ? 2 : 1;
  const tile = Math.max(12, Math.floor(height / 34 + 0.5));
  const tiles = { x: Math.ceil(width / tile), y: Math.ceil(height / tile) };
  const bins = 128 * slots + 8;
  return { slots, tile, tiles, bins, c: { width: Math.max(width, tiles.x * 12), height: bins + tiles.y } };
}

/** What each pass reads, in Shadertoy's order: a buffer read by itself is last frame's; any other, this frame's. */
export const SILK_CHANNELS: Readonly<Record<SilkPass, readonly (SilkPass | 'd-prev' | 'a-prev')[]>> = {
  a: ['a-prev'],
  b: ['a'],
  c: ['b'],
  d: ['c', 'd-prev', 'a'],
  image: ['a', 'b', 'c', 'd'],
};

/** iDate as Shadertoy gives it: year, month (0-11), day, seconds since midnight. */
export function shadertoyDate(now: Date): [number, number, number, number] {
  return [now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000];
}

/** The box until the first frame, and where float buffers are missing: a pale ribbon across a night sky. */
export const SILK_WAVES_FALLBACK = 'radial-gradient(ellipse 85% 20% at 50% 55%, rgba(225,230,250,.7), rgba(150,160,210,.2) 55%, transparent 75%), linear-gradient(#0d1020, #1b1f38)';
