// @ts-nocheck
/**
 * Home's background shaders. The owner picks one (or none) in Customize; it runs behind the dashboard
 * on the GPU, fixed in place (it never follows the pointer), pauses when Home is not on screen, and
 * stands still under reduced motion.
 *
 * Every shader reads the same uniforms and takes its colours from the theme, so each stays inside the
 * app's black-and-white look. Pure data: the component that runs them is
 * components/home-widgets/ShaderBackground.tsx.
 */

export type BackgroundId = 'none' | 'liquid-metal' | 'grid' | 'aurora' | 'gradient-wave' | 'mesh-gradient';

export interface BackgroundDef {
  readonly id: BackgroundId;
  readonly label: string;
  readonly hint: string;
  /** Fragment shader source, or null for the plain Home. */
  readonly fragment: string | null;
  /** Set when the shader paints its own light page whatever the theme, so text set straight on the page turns dark. */
  readonly tone?: 'light';
}

export const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/** Uniforms every fragment shader may use. */
export const SHADER_UNIFORMS = ['u_resolution', 'u_pointer', 'u_pointer_strength', 'u_time', 'u_distortion', 'u_scale', 'u_base', 'u_metal', 'u_highlight', 'u_dpr'] as const;

/** Declarations and helpers every background shader starts from; Software.Supply shaders run on it too. */
export const SHADER_PRELUDE = `
precision highp float;

varying vec2 v_uv;
uniform vec2 u_resolution;
uniform vec2 u_pointer;
uniform float u_pointer_strength;
uniform float u_time;
uniform float u_distortion;
uniform float u_scale;
uniform vec3 u_base;
uniform vec3 u_metal;
uniform vec3 u_highlight;
uniform float u_dpr;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + 1.0), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float weight = 0.52;
  mat2 rotation = mat2(0.80, -0.60, 0.60, 0.80);
  for (int octave = 0; octave < 4; octave++) {
    value += noise(p) * weight;
    p = rotation * p * 2.03 + 17.17;
    weight *= 0.5;
  }
  return value;
}

/** The point in aspect-corrected space, pushed away from the pointer. */
vec2 field(out vec2 delta) {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0) * u_scale;
  vec2 pointer = (u_pointer - 0.5) * vec2(aspect, 1.0) * u_scale;
  delta = p - pointer;
  float falloff = exp(-dot(delta, delta) * 2.6);
  p += (delta / max(length(delta), 0.001)) * falloff * u_distortion * 0.16 * u_pointer_strength;
  return p;
}

vec3 finish(vec3 color) {
  color += (hash21(gl_FragCoord.xy + floor(u_time * 12.0)) - 0.5) * 0.004;
  float vignette = 1.0 - smoothstep(0.48, 1.08, length((v_uv - 0.5) * vec2(0.82, 1.0)));
  color *= 0.76 + vignette * 0.24;
  return clamp(color, 0.0, 1.0);
}
`;

const LIQUID_METAL = `${SHADER_PRELUDE}
float liquidField(vec2 p, float time) {
  vec2 drift = vec2(time * 0.045, -time * 0.032);
  vec2 firstWarp = vec2(fbm(p * 0.72 + drift), fbm(p * 0.76 + vec2(5.2, 1.3) - drift.yx));
  vec2 secondWarp = vec2(
    fbm(p * 0.78 + firstWarp * 2.7 + vec2(1.7, 9.2) + drift * 1.3),
    fbm(p * 0.74 + firstWarp * 2.5 + vec2(8.3, 2.8) - drift * 1.1)
  );
  return fbm(p * 0.68 + secondWarp * (2.75 * u_distortion));
}

void main() {
  vec2 delta;
  vec2 p = field(delta);
  float f = liquidField(p, u_time);
  float shadow = smoothstep(0.18, 0.42, f);
  float silver = smoothstep(0.38, 0.64, f);
  float specular = smoothstep(0.60, 0.82, f);
  vec3 color = mix(vec3(0.0), u_base, shadow);
  color = mix(color, u_metal, silver * 0.88);
  color = mix(color, u_highlight, specular * 0.94);
  float soft = smoothstep(0.0, 0.13, 0.13 - abs(f - 0.51));
  color = mix(color, u_highlight, soft * 0.12);
  gl_FragColor = vec4(finish(color), 1.0);
}
`;

/**
 * Silk: the owner's reference (2026-10-24), "Silk" by Giorgi Azmaipharashvili, MIT License, Copyright (c) 2024
 * Giorgi Azmaipharashvili (notice kept below). Inverted (dark) silk with a woven fabric grain. Mouse push left out.
 */
const GRID = `${SHADER_PRELUDE}
// Dots are sized in real pixels, so a full-screen window gets the same fine field as a small one.
const float PITCH = 18.0;
const float MIN_R = 0.07;
const float MAX_R = 0.14;

void main() {
  vec2 px = gl_FragCoord.xy / u_dpr;
  vec2 p = px / PITCH;
  vec2 cell = fract(p) - 0.5;
  vec2 id = floor(p);
  float d = length(cell);
  vec2 centre = 0.5 * u_resolution / u_dpr / PITCH;
  float wave = sin(length(id - centre) * 0.32 - u_time * 1.1) * 0.5 + 0.5;
  float breathe = 0.5 + 0.5 * sin(u_time * 0.45 + hash21(id) * 6.2831);
  float radius = mix(MIN_R, MAX_R, mix(breathe * 0.4, wave, 0.65));
  float dotMask = 1.0 - smoothstep(radius - 0.04, radius + 0.04, d);
  vec3 color = u_base;
  color = mix(color, u_metal, dotMask * 0.55);
  color = mix(color, u_highlight, dotMask * wave * 0.6);
  gl_FragColor = vec4(finish(color), 1.0);
}
`;

// Curtains of light hung from a ridge, drifting sideways, over a dark sky with a few stars.
const AURORA = `${SHADER_PRELUDE}
void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 uv = v_uv;
  float t = u_time * 0.05;
  float x = uv.x * aspect;
  vec3 color = mix(u_base * 0.55, u_base, smoothstep(0.0, 0.9, uv.y));
  float light = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float drift = fbm(vec2(x * 0.7 + fi * 3.1, t + fi)) * 1.6;
    float centre = 0.62 + 0.1 * sin(x * 1.3 + t * 3.0 + fi * 1.7) + drift * 0.12 - fi * 0.07;
    float band = exp(-pow((uv.y - centre) / (0.1 + 0.035 * fi), 2.0));
    float rays = pow(noise(vec2(x * 38.0 + fi * 11.0, t * 2.0 + fi)), 1.7);
    float shimmer = 0.55 + 0.45 * noise(vec2(x * 3.0 - t * 4.0, fi * 5.0 + uv.y * 2.0));
    light += band * (0.35 + 0.65 * rays) * shimmer * (0.85 - fi * 0.18);
  }
  color = mix(color, u_metal, clamp(light * 0.62, 0.0, 1.0));
  color = mix(color, u_highlight, clamp(light * light * 0.7, 0.0, 1.0));
  vec2 sc = gl_FragCoord.xy / u_dpr / 16.0;
  vec2 sid = floor(sc);
  vec2 sj = vec2(hash21(sid + 3.1), hash21(sid + 8.7)) * 0.5 - 0.25;
  float star = step(0.93, hash21(sid)) * (1.0 - smoothstep(0.0, 0.06, length(fract(sc) - 0.5 - sj))) * (0.45 + 0.55 * hash21(sid + 7.0));
  color += u_highlight * star * (1.0 - clamp(light * 2.0, 0.0, 1.0)) * 0.8 * smoothstep(0.3, 0.9, uv.y);
  gl_FragColor = vec4(finish(color), 1.0);
}
`;

// A night sky: three drifting layers of fine stars that twinkle, over a faint nebula.
export const BACKGROUNDS: readonly BackgroundDef[] = [
  { id: 'none', label: 'None', hint: 'The plain dashboard', fragment: null },
  { id: 'liquid-metal', label: 'Liquid metal', hint: 'Slow, reflective chrome', fragment: LIQUID_METAL },
  { id: 'grid', label: 'Dots', hint: 'A fine dot field that ripples from the centre', fragment: GRID },
  { id: 'aurora', label: 'Aurora', hint: 'Curtains of light over a starry sky', fragment: AURORA },
  { id: 'mesh-gradient', label: 'Mesh gradient', hint: 'Pink, gold and violet light drifting through ink', fragment: null },
  { id: 'gradient-wave', label: 'Gradient wave', hint: 'Sky and white folding through each other', fragment: null, tone: 'light' },
];

export const DEFAULT_BACKGROUND: BackgroundId = 'none';

const KEY = 'wholestack.home.background.v1';

export function isBackgroundId(v: unknown): v is BackgroundId {
  return typeof v === 'string' && BACKGROUNDS.some((b) => b.id === v);
}

export function backgroundDef(id: BackgroundId): BackgroundDef {
  return BACKGROUNDS.find((b) => b.id === id) ?? BACKGROUNDS[0]!;
}

export function loadBackground(): BackgroundId {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null;
    return isBackgroundId(raw) ? raw : DEFAULT_BACKGROUND;
  } catch {
    return DEFAULT_BACKGROUND;
  }
}

export function saveBackground(id: BackgroundId): void {
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    // Storage blocked: the choice holds for this session.
  }
}

/** Colours a shader runs in: light on a light theme, dark on a dark one. All greys: the app stays black and white. */
export interface ShaderPalette {
  readonly base: readonly [number, number, number];
  readonly metal: readonly [number, number, number];
  readonly highlight: readonly [number, number, number];
}

const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

export const PALETTES: Readonly<Record<'dark' | 'light', ShaderPalette>> = {
  dark: { base: hex('#161616'), metal: hex('#7d8396'), highlight: hex('#e4e6ee') },
  light: { base: hex('#e9e8e5'), metal: hex('#c2c4cc'), highlight: hex('#ffffff') },
};

// ── Cards over the background ──────────────────────────────────────────────

/**
 * How the dashboard's cards sit over the background. `null` means "as the app decides": solid with no
 * background, softly frosted glass with one. Once the owner moves a control the value is theirs.
 */
export interface CardStyle {
  /** Card opacity, 0 (clear) to 100 (solid). */
  readonly opacity: number | null;
  /** Backdrop blur in px, 0 to 40. */
  readonly frost: number | null;
  /** A #rrggbb tint, or null for the theme's own plate colour. */
  readonly tint: string | null;
}

export const DEFAULT_CARD_STYLE: CardStyle = { opacity: null, frost: null, tint: null };

const CARD_KEY = 'wholestack.home.cards.v1';

const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(Math.max(v, lo), hi)) : null);

export function sanitizeCardStyle(raw: unknown): CardStyle {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    opacity: num(o.opacity, 0, 100),
    frost: num(o.frost, 0, 40),
    tint: typeof o.tint === 'string' && /^#[0-9a-f]{6}$/i.test(o.tint) ? o.tint.toLowerCase() : null,
  };
}

export function loadCardStyle(): CardStyle {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CARD_KEY) : null;
    return raw ? sanitizeCardStyle(JSON.parse(raw)) : DEFAULT_CARD_STYLE;
  } catch {
    return DEFAULT_CARD_STYLE;
  }
}

export function saveCardStyle(style: CardStyle): void {
  try {
    window.localStorage.setItem(CARD_KEY, JSON.stringify(style));
  } catch {
    // Storage blocked: the look holds for this session.
  }
}

/** What the controls show and the cards use: the owner's values, else the app's defaults for this background. */
export function effectiveCardStyle(style: CardStyle, hasBackground: boolean): { opacity: number; frost: number; tint: string | null } {
  return { opacity: style.opacity ?? (hasBackground ? 72 : 100), frost: style.frost ?? (hasBackground ? 18 : 0), tint: style.tint };
}
