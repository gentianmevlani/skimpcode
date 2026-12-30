// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Appearance → design tokens. Pure functions shared by the preload (applies tokens
 * before first paint), the renderer (live preview) and the main process (window
 * background), so all three always agree.
 *
 * Every surface reads a small set of channel tokens:
 *   --stage / --stage-rgb   the backdrop
 *   --ink-rgb               foreground text (all --fg-* tints derive from it)
 *   --hi-rgb                hairlines and fills over the stage (white on dark, black on light)
 *   --void-rgb              wells and scrims, "further than the stage" (black on dark, white on light)
 *   --shade-rgb             drop shadows
 *   --accent / --on-accent  primary action, focus ring, selection
 * styles.css derives every other color token (--fg-2, --line, --fill-*, --glass...) from these.
 */
import { DEFAULT_APPEARANCE, normalizeHexColor, type AppearanceSettings, type SettingsSnapshot } from './settings.js';

export interface Palette {
  stage: string;
  /** Solid raised surface (cards, menus without glass). */
  plate: string;
  ink: string;
  accent: string;
}

export interface ThemeDef {
  id: string;
  label: string;
  description: string;
  dark: Palette;
  light: Palette;
  /**
   * The rail: the sidebar, title bar, dock and toasts. In light mode it stays dark so the
   * chrome frames the paper canvas; defaults to the theme's dark palette.
   */
  rail?: Palette;
  /** No hue anywhere: glass desaturates what shows through it and chromatic marks go grey. */
  monochrome?: boolean;
  /** Scales every corner radius on top of the owner's Corners setting: below 1 is squarer. */
  corners?: number;
}

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'macos',
    label: 'macOS',
    // Black, white and greys only (owner, 2026-10-30): no system blue, no tinted graphite.
    description: 'Black, white and greys on Mac structure: system typography, one unified window, familiar Mac controls.',
    dark: { stage: '#0e0e0f', plate: '#18181a', ink: '#f5f5f5', accent: '#f5f5f5' },
    light: { stage: '#f5f5f5', plate: '#ffffff', ink: '#1d1d1f', accent: '#1d1d1f' },
    monochrome: true,
    // Squarer corners (owner, 2026-10-30): cards near 8px, controls 6px.
    corners: 0.6,
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    description: 'Graphite plates on an obsidian stage, bone ink, no hue.',
    dark: { stage: '#09090b', plate: '#141417', ink: '#f2f1ee', accent: '#f2f1ee' },
    light: { stage: '#f4f4f2', plate: '#ffffff', ink: '#111113', accent: '#111113' },
    rail: { stage: '#0e0e10', plate: '#19191c', ink: '#ecebe8', accent: '#ffffff' },
    monochrome: true,
  },
  {
    id: 'paper',
    label: 'Paper & Ink',
    description: 'White paper, a black rail, no hue.',
    dark: { stage: '#0f0f10', plate: '#18181a', ink: '#f1f1ef', accent: '#f1f1ef' },
    light: { stage: '#f5f5f4', plate: '#ffffff', ink: '#141415', accent: '#141415' },
    rail: { stage: '#121213', plate: '#1e1e20', ink: '#e9e9e6', accent: '#ffffff' },
    monochrome: true,
  },
  {
    id: 'wholestack',
    label: 'Jargonaut',
    description: 'The original light table: bone on near-black, no hue.',
    dark: { stage: '#050506', plate: '#0b0b0d', ink: '#f2f0eb', accent: '#f2f0eb' },
    light: { stage: '#f4f3ef', plate: '#ffffff', ink: '#121214', accent: '#121214' },
    monochrome: true,
  },
  {
    id: 'graphite',
    label: 'Graphite',
    description: 'Cool neutral greys with a calm blue accent.',
    dark: { stage: '#15171b', plate: '#1c1f24', ink: '#e7e9ee', accent: '#7aa7ff' },
    light: { stage: '#eef0f3', plate: '#ffffff', ink: '#1a1d22', accent: '#2f6bd8' },
  },
  {
    id: 'nord',
    label: 'Nord',
    description: 'Arctic slate and frost.',
    dark: { stage: '#2a303b', plate: '#323946', ink: '#eceff4', accent: '#88c0d0' },
    light: { stage: '#eceff4', plate: '#f8f9fb', ink: '#2e3440', accent: '#5e81ac' },
  },
  {
    id: 'solarized',
    label: 'Solarized',
    description: 'Ethan Schoonover’s precision palette.',
    dark: { stage: '#002b36', plate: '#073642', ink: '#eee8d5', accent: '#b58900' },
    light: { stage: '#fdf6e3', plate: '#fffbef', ink: '#073642', accent: '#268bd2' },
  },
  {
    id: 'forest',
    label: 'Forest',
    description: 'Deep evergreen with a fresh green accent.',
    dark: { stage: '#0b1410', plate: '#111e18', ink: '#e3eee6', accent: '#5fd08a' },
    light: { stage: '#f1f5f0', plate: '#ffffff', ink: '#13261a', accent: '#1f8a4c' },
  },
  {
    id: 'ember',
    label: 'Ember',
    description: 'Warm charcoal and a glowing orange.',
    dark: { stage: '#140d0a', plate: '#1d1410', ink: '#f5e9e1', accent: '#ff8a4c' },
    light: { stage: '#fbf4ef', plate: '#ffffff', ink: '#2a1810', accent: '#d2541b' },
  },
  {
    id: 'dusk',
    label: 'Dusk',
    description: 'Violet twilight.',
    dark: { stage: '#110e1b', plate: '#191527', ink: '#ece8f7', accent: '#a78bfa' },
    light: { stage: '#f6f4fb', plate: '#ffffff', ink: '#1f1833', accent: '#6d4ae0' },
  },
  {
    id: 'contrast',
    label: 'High contrast',
    description: 'Pure black and white with a vivid accent, for maximum legibility.',
    dark: { stage: '#000000', plate: '#0a0a0a', ink: '#ffffff', accent: '#ffd60a' },
    light: { stage: '#ffffff', plate: '#ffffff', ink: '#000000', accent: '#0040dd' },
  },
];

export const DEFAULT_THEME_ID = 'macos';

export interface FontDef {
  id: string;
  label: string;
  stack: string;
}

const SYSTEM_SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro', system-ui, sans-serif";
const SYSTEM_MONO = "'SF Mono', ui-monospace, Menlo, monospace";
/** Bundled in public/fonts (OFL). The variable faces carry every weight. */
const GEIST = `'Geist', ${SYSTEM_SANS}`;
const GEIST_MONO = `'Geist Mono', ${SYSTEM_MONO}`;
const DM_SANS = `'DM Sans Variable', 'DM Sans', ${SYSTEM_SANS}`;
/** Page titles: the interface face, set large and tight. One family across the app. */
export const DISPLAY_STACK = `'Geist', -apple-system, BlinkMacSystemFont, 'SF Pro Display', system-ui, sans-serif`;

export const UI_FONTS: readonly FontDef[] = [
  { id: 'geist', label: 'Geist', stack: GEIST },
  { id: 'dm-sans', label: 'DM Sans', stack: DM_SANS },
  { id: 'system', label: 'System (SF Pro)', stack: SYSTEM_SANS },
  { id: 'inter', label: 'Inter', stack: `'Inter', 'Inter Variable', ${SYSTEM_SANS}` },
  { id: 'helvetica', label: 'Helvetica Neue', stack: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
  { id: 'avenir', label: 'Avenir Next', stack: `'Avenir Next', Avenir, ${SYSTEM_SANS}` },
  { id: 'rounded', label: 'SF Rounded', stack: `ui-rounded, 'SF Pro Rounded', ${SYSTEM_SANS}` },
  { id: 'plex', label: 'IBM Plex Sans', stack: `'IBM Plex Sans', ${SYSTEM_SANS}` },
  { id: 'serif', label: 'New York (serif)', stack: "ui-serif, 'New York', Charter, Georgia, serif" },
  { id: 'mono', label: 'Monospace everywhere', stack: SYSTEM_MONO },
];

export const MONO_FONTS: readonly FontDef[] = [
  { id: 'geist-mono', label: 'Geist Mono', stack: GEIST_MONO },
  { id: 'sf-mono', label: 'SF Mono', stack: SYSTEM_MONO },
  { id: 'menlo', label: 'Menlo', stack: 'Menlo, ui-monospace, monospace' },
  { id: 'monaco', label: 'Monaco', stack: 'Monaco, ui-monospace, Menlo, monospace' },
  { id: 'jetbrains', label: 'JetBrains Mono', stack: `'JetBrains Mono', ${SYSTEM_MONO}` },
  { id: 'fira', label: 'Fira Code', stack: `'Fira Code', ${SYSTEM_MONO}` },
  { id: 'plex-mono', label: 'IBM Plex Mono', stack: `'IBM Plex Mono', ${SYSTEM_MONO}` },
  { id: 'courier', label: 'Courier New', stack: "'Courier New', Courier, monospace" },
];

export const SERIF_STACK = "ui-serif, 'New York', Charter, Georgia, 'Times New Roman', serif";

export const RADIUS_SCALE: Record<AppearanceSettings['radius'], number> = { sharp: 0.5, subtle: 0.75, default: 1, round: 1.3 };
export const DENSITY_SCALE: Record<AppearanceSettings['density'], number> = { compact: 0.86, comfortable: 1, spacious: 1.14 };
export const LINE_HEIGHT_VALUE: Record<AppearanceSettings['lineHeight'], number> = { tight: 1.3, normal: 1.45, relaxed: 1.62 };
/** The size every px value in the stylesheets was authored at. */
export const AUTHORED_FONT_SIZE = 13;

export function themeById(id: string): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}
function fontStack(list: readonly FontDef[], id: string): string {
  return (list.find((f) => f.id === id) ?? list[0]!).stack;
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = normalizeHexColor(hex) ?? '#000000';
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
const rgbList = (hex: string) => hexToRgb(hex).join(', ');
/** `t` of the way from `a` to `b`, as #rrggbb. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  const c = x.map((v, i) => Math.round(v + (y[i]! - v) * t)) as [number, number, number];
  return `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG relative luminance, 0..1. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** Text color that reads on `bg`: the theme's stage or ink, whichever contrasts more. */
function onColor(bg: string, p: Palette): string {
  return contrastRatio(bg, p.stage) >= contrastRatio(bg, p.ink) ? p.stage : p.ink;
}

export type ResolvedMode = 'light' | 'dark';

export function resolveMode(a: Pick<AppearanceSettings, 'mode'>, systemDark: boolean): ResolvedMode {
  return a.mode === 'system' ? (systemDark ? 'dark' : 'light') : a.mode;
}

export interface ComputedAppearance {
  mode: ResolvedMode;
  themeId: string;
  reducedMotion: boolean;
  /** Window background for BrowserWindow (matches --stage, so no flash behind the page). */
  background: string;
  /** CSS custom properties to set on <html>. */
  tokens: Record<string, string>;
  /** data-* attributes to set on <html>. */
  attributes: Record<string, string>;
}

export function computeAppearance(appearance: AppearanceSettings | undefined, env: { systemDark: boolean; systemReducedMotion: boolean; systemReducedTransparency?: boolean }): ComputedAppearance {
  const a = appearance ?? DEFAULT_APPEARANCE;
  const theme = themeById(a.theme);
  const mode = resolveMode(a, env.systemDark);
  const base = theme[mode];
  // The macOS glass theme stays black and white, including primary actions and focus rings.
  const chosenAccent = theme.id === 'macos' ? null : normalizeHexColor(a.accent);
  const accent = chosenAccent ?? base.accent;
  const p: Palette = { ...base, accent };
  const dark = mode === 'dark';
  const reducedMotion = a.motion === 'reduce' || (a.motion === 'system' && env.systemReducedMotion);
  const r = (RADIUS_SCALE[a.radius] ?? 1) * (theme.corners ?? 1);
  const d = DENSITY_SCALE[a.density] ?? 1;
  const translucency = a.translucency && !env.systemReducedTransparency;
  const glassAlpha = translucency ? (dark ? 0.72 : 0.8) : 1;
  const glassStrongAlpha = translucency ? (dark ? 0.9 : 0.92) : 1;
  // The rail stays dark in both modes: the theme's own dark palette on light, a deeper cut of it on dark.
  const railBase: Palette = theme.id === 'macos' ? base : dark
    ? { stage: mixHex(theme.dark.stage, '#000000', 0.3), plate: mixHex(theme.dark.plate, '#000000', 0.18), ink: theme.dark.ink, accent: theme.dark.accent }
    : (theme.rail ?? theme.dark);
  const rail: Palette = { ...railBase, accent: chosenAccent ?? railBase.accent };
  const px = (n: number) => `${Math.round(n * 100) / 100}px`;
  const stageRgb = rgbList(p.stage);
  const plateRgb = rgbList(p.plate);

  // Islands (Studio, the Jargonaut desk) follow the current mode: one dark app, no white page inside it.
  const islandMode: ResolvedMode = mode;
  const ib = theme[islandMode];
  const ip: Palette = { ...ib, accent: chosenAccent ?? ib.accent };
  const islandDark = islandMode === 'dark';

  const tokens: Record<string, string> = {
    'color-scheme': mode,
    '--stage': p.stage,
    '--stage-rgb': stageRgb,
    '--plate-rgb': plateRgb,
    '--ink-rgb': rgbList(p.ink),
    '--hi-rgb': dark ? '255, 255, 255' : '0, 0, 0',
    '--void-rgb': dark ? '0, 0, 0' : '255, 255, 255',
    '--shade-rgb': dark ? '0, 0, 0' : theme.monochrome ? '0, 0, 0' : '40, 40, 52',
    '--bone': p.ink,
    '--fg': p.ink,
    '--white': dark ? '#ffffff' : '#000000',
    '--plate-solid': p.plate,
    '--plate': `rgba(${plateRgb}, ${dark ? 0.72 : 0.96})`,
    '--well': dark ? 'rgba(0, 0, 0, 0.42)' : `rgba(${rgbList(p.ink)}, 0.05)`,
    '--glass': `rgba(${plateRgb}, ${glassAlpha})`,
    '--glass-strong': `rgba(${plateRgb}, ${glassStrongAlpha})`,
    '--glass-blur': translucency ? `blur(24px) saturate(${theme.monochrome ? '0%' : '140%'})` : 'none',
    '--rail-stage': rail.stage,
    '--rail-stage-rgb': rgbList(rail.stage),
    '--rail-plate-rgb': rgbList(rail.plate),
    '--rail-ink-rgb': rgbList(rail.ink),
    '--rail-accent': rail.accent,
    '--rail-accent-rgb': rgbList(rail.accent),
    '--rail-on-accent': onColor(rail.accent, rail),
    '--accent': p.accent,
    '--accent-rgb': rgbList(p.accent),
    '--on-accent': onColor(p.accent, p),
    '--font-sans': fontStack(UI_FONTS, a.uiFont),
    '--font-mono': fontStack(MONO_FONTS, a.monoFont),
    '--font-serif': SERIF_STACK,
    '--font-display': theme.id === 'macos' ? fontStack(UI_FONTS, a.uiFont) : DISPLAY_STACK,
    '--font-size': px(a.fontSize),
    '--text-scale': String(Math.round((a.fontSize / AUTHORED_FONT_SIZE) * 1000) / 1000),
    // The same scale under a name nothing overrides, so a part of the page can multiply it (the desktop's widget text).
    '--app-text-scale': String(Math.round((a.fontSize / AUTHORED_FONT_SIZE) * 1000) / 1000),
    '--line-height': String(LINE_HEIGHT_VALUE[a.lineHeight] ?? 1.45),
    '--density': String(d),
    '--topbar-h': px(52 * d),
    '--gutter': px(32 * d),
    '--radius-scale': String(r),
    // Controls stay pills unless the owner picks Sharp; containers scale with the ramp.
    '--r-control': theme.id === 'macos' ? px(10 * r) : a.radius === 'sharp' ? px(6) : '999px',
    '--r-xs': px(6 * r),
    '--r-sm': px(10 * r),
    '--r-md': px(14 * r),
    '--r-lg': px(18 * r),
    '--r-xl': px(24 * r),
    '--island-scheme': islandMode,
    '--island-stage': ip.stage,
    '--island-stage-rgb': rgbList(ip.stage),
    '--island-plate-rgb': rgbList(ip.plate),
    '--island-ink-rgb': rgbList(ip.ink),
    '--island-hi-rgb': islandDark ? '255, 255, 255' : '0, 0, 0',
    '--island-void-rgb': islandDark ? '0, 0, 0' : '255, 255, 255',
    '--island-shade-rgb': islandDark ? '0, 0, 0' : '40, 40, 52',
    '--island-accent': ip.accent,
    '--island-accent-rgb': rgbList(ip.accent),
    '--island-on-accent': onColor(ip.accent, ip),
    '--island-white': islandDark ? '#ffffff' : '#000000',
    '--fast': reducedMotion ? '0ms' : '140ms',
    '--base': reducedMotion ? '0ms' : '220ms',
    '--spring-dur': reducedMotion ? '0ms' : '520ms',
  };
  return {
    mode,
    themeId: theme.id,
    reducedMotion,
    background: p.stage,
    tokens,
    attributes: {
      'data-theme': theme.id,
      'data-mode': mode,
      'data-motion': reducedMotion ? 'reduce' : 'full',
      'data-density': a.density,
      'data-glass': translucency ? 'on' : 'off',
      'data-mono': theme.monochrome ? 'true' : 'false',
    },
  };
}

/** The bits of a DOM element appearance needs; a real HTMLElement satisfies it. */
export interface TokenTarget {
  style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
}

export function applyComputedAppearance(el: TokenTarget, computed: ComputedAppearance): void {
  for (const [k, v] of Object.entries(computed.tokens)) el.style.setProperty(k, v);
  for (const [k, v] of Object.entries(computed.attributes)) el.setAttribute(k, v);
}

export function applySnapshot(el: TokenTarget, snapshot: SettingsSnapshot): ComputedAppearance {
  const computed = computeAppearance(snapshot.settings.appearance, snapshot);
  applyComputedAppearance(el, computed);
  return computed;
}

/** The minimal document surface `applyBeforeFirstPaint` needs (real `document` satisfies it). */
export interface BootDocument {
  documentElement: TokenTarget | null;
}
export interface BootObserver {
  observe(target: unknown, options: { childList: boolean; subtree?: boolean }): void;
  disconnect(): void;
}

/**
 * Apply appearance to <html> before the page paints. A preload can run before the parser
 * has created <html>; in that case watch the document and apply the instant it exists.
 * Returns true when applied synchronously.
 */
export function applyBeforeFirstPaint(
  doc: BootDocument,
  snapshot: SettingsSnapshot,
  makeObserver?: (callback: () => void) => BootObserver,
): boolean {
  if (doc.documentElement) {
    applySnapshot(doc.documentElement, snapshot);
    return true;
  }
  if (!makeObserver) return false;
  const obs = makeObserver(() => {
    if (!doc.documentElement) return;
    obs.disconnect();
    applySnapshot(doc.documentElement, snapshot);
  });
  obs.observe(doc, { childList: true, subtree: false });
  return false;
}
