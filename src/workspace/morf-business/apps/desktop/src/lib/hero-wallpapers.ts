/**
 * Live backgrounds for Home's top card (owner, 2026-10-26: the old fragment-shader wallpapers are gone, we start over).
 * Each is a small canvas component drawn behind the card's text by components/home-widgets/HeroBackdrop.tsx:
 *   Metal  liquid chrome ribbons in a studio light rig (WebGL), the pointer steers the key light.
 *   Grid   a fine grid that takes colour where the pointer passes (canvas 2D).
 *   Rain   neon data streams that part around the pointer (canvas 2D).
 *   Sphere a slowly turning sphere of linked, pulsing nodes (three.js).
 *   Glyphs an ASCII plasma field the pointer pushes through (canvas 2D).
 *   Halftone a horizon printed in halftone dots that melt into a smooth glow; the pointer is a loupe and leaves a trail (WebGL2).
 *   Aurora, Liquid, Nebula, Silk  soft shader fields from lib/hero-shaders.ts (owner, 2026-11-09), one WebGL2 runner.
 * Nothing is downloaded, each one pauses off screen and stands still under reduced motion, and the card darkens
 * them under its text.
 */

import { SHADER_FALLBACKS } from './hero-shaders';
import { SILK_WAVES_FALLBACK } from './silk-waves';

export const WALLPAPER_IDS = ['none', 'halftone', 'metal', 'grid', 'rain', 'topology', 'ascii', 'aurora', 'liquid', 'nebula', 'silk', 'silkwaves', 'orbit', 'neonwave', 'sunset', 'ocean', 'forest', 'candy', 'graphite', 'custom'] as const;
/** Colour washes drawn in CSS alone (components/home-widgets/GradientWall.tsx): no canvas, no cost. Custom takes the owner's two colours. */
export const GRADIENT_WALLPAPERS = ['sunset', 'ocean', 'forest', 'candy', 'graphite', 'custom'] as const;
export const isGradientWallpaper = (id: string): boolean => (GRADIENT_WALLPAPERS as readonly string[]).includes(id);
export type WallpaperId = (typeof WALLPAPER_IDS)[number];

export interface WallpaperDef {
  readonly id: WallpaperId;
  readonly label: string;
  /** A CSS gradient for the picker swatch. */
  readonly swatch: string;
}

export const WALLPAPERS: readonly WallpaperDef[] = [
  { id: 'none', label: 'Plain', swatch: 'var(--plate-solid)' },
  { id: 'halftone', label: 'Halftone', swatch: 'radial-gradient(circle at 1.5px 1.5px, rgba(255,255,255,.55) 0.9px, transparent 1.2px) 0 0 / 4px 4px, radial-gradient(ellipse 140% 95% at 50% -40%, #0a0a0a 20%, #7a2a10 55%, #f0602a 78%, #fff1e6)' },
  { id: 'metal', label: 'Metal', swatch: 'linear-gradient(120deg, #101114 20%, #f2f3f5 42%, #8e9096 55%, #101114 78%)' },
  { id: 'grid', label: 'Grid', swatch: 'linear-gradient(90deg, rgba(255,255,255,.14) 1px, transparent 1px) 0 0 / 8px 8px, linear-gradient(rgba(255,255,255,.14) 1px, transparent 1px) 0 0 / 8px 8px, linear-gradient(160deg, #ffd23a, #ff4d6d 55%, #3a6bff)' },
  { id: 'rain', label: 'Rain', swatch: 'linear-gradient(100deg, #020308 30%, #22e6ff 52%, #8a5cff 66%, #ff3d9a 82%)' },
  { id: 'topology', label: 'Sphere', swatch: 'radial-gradient(circle at 62% 50%, #fff 0 2px, transparent 3px), radial-gradient(circle at 62% 50%, rgba(255,255,255,.35) 0 28%, transparent 62%), #08090c' },
  { id: 'ascii', label: 'Glyphs', swatch: 'repeating-linear-gradient(90deg, rgba(255,255,255,.55) 0 2px, transparent 2px 5px), repeating-linear-gradient(0deg, rgba(255,255,255,.35) 0 2px, transparent 2px 6px), #0a0b0f' },
  { id: 'aurora', label: 'Aurora', swatch: SHADER_FALLBACKS.aurora },
  { id: 'liquid', label: 'Liquid', swatch: SHADER_FALLBACKS.liquid },
  { id: 'nebula', label: 'Nebula', swatch: SHADER_FALLBACKS.nebula },
  { id: 'silk', label: 'Silk', swatch: SHADER_FALLBACKS.silk },
  { id: 'silkwaves', label: 'Silk Waves', swatch: SILK_WAVES_FALLBACK },
  { id: 'orbit', label: 'Orbit', swatch: SHADER_FALLBACKS.orbit },
  { id: 'neonwave', label: 'Neonwave', swatch: SHADER_FALLBACKS.neonwave },
  { id: 'sunset', label: 'Sunset', swatch: 'radial-gradient(circle at 20% 90%, #ff7a45, transparent 60%), radial-gradient(circle at 85% 20%, #c0357e, transparent 60%), #2a1236' },
  { id: 'ocean', label: 'Ocean', swatch: 'radial-gradient(circle at 15% 85%, #17b6c9, transparent 60%), radial-gradient(circle at 85% 15%, #2f5bd8, transparent 60%), #071a33' },
  { id: 'forest', label: 'Forest', swatch: 'radial-gradient(circle at 20% 90%, #8fbf5a, transparent 58%), radial-gradient(circle at 85% 15%, #1f7a5c, transparent 60%), #08201a' },
  { id: 'candy', label: 'Candy', swatch: 'radial-gradient(circle at 15% 85%, #ffb3d9, transparent 58%), radial-gradient(circle at 85% 15%, #9ad0ff, transparent 60%), #3c2a5e' },
  { id: 'graphite', label: 'Graphite', swatch: 'radial-gradient(circle at 25% 85%, #5a5d66, transparent 60%), radial-gradient(circle at 85% 20%, #34363c, transparent 60%), #0e0f12' },
  { id: 'custom', label: 'Your colours', swatch: 'conic-gradient(from 200deg, #ff5e5e, #ffd25e, #5eff9e, #5ec8ff, #b05eff, #ff5e5e)' },
];

export const wallpaperDef = (id: WallpaperId): WallpaperDef => WALLPAPERS.find((w) => w.id === id) ?? WALLPAPERS[0]!;

/**
 * The same wallpapers, offered behind the whole desktop (owner, 2026-11-10: "more shaders for the top card than there
 * is actual backgrounds"). Plain is the desktop with none; Your colours belongs to the top card, whose two colours it
 * uses; Aurora is already a desktop background of its own.
 */
export const DESKTOP_WALLPAPERS: readonly WallpaperDef[] = WALLPAPERS.filter((w) => w.id !== 'none' && w.id !== 'custom' && w.id !== 'aurora');

const DESK_WALL_KEY = 'morf.desktop-wall.v1';

/** The wallpaper behind the desktop, or null for one of the desktop's own backgrounds (lib/home-backgrounds). */
export function loadDeskWall(): WallpaperId | null {
  try {
    const saved = window.localStorage.getItem(DESK_WALL_KEY);
    return DESKTOP_WALLPAPERS.some((w) => w.id === saved) ? (saved as WallpaperId) : null;
  } catch {
    return null;
  }
}

export function saveDeskWall(id: WallpaperId | null): void {
  try {
    if (id) window.localStorage.setItem(DESK_WALL_KEY, id);
    else window.localStorage.removeItem(DESK_WALL_KEY);
  } catch {
    /* it still shows for this launch */
  }
}
