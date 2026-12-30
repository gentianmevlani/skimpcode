/**
 * macOS Hardware Notch Geometry, 4-State Morphing Bounds, SVG Clip-Path & Mouse Passthrough
 * (`apps/desktop/shared/notch-geometry.ts`).
 */

export type NotchState = 'hidden' | 'pill' | 'expanded' | 'conversation';

export const NOTCH_CUTOUT_WIDTH = 210;
export const NOTCH_CUTOUT_HEIGHT = 32;

export const NOTCH_DIMENSIONS: Readonly<Record<NotchState, { readonly width: number; readonly height: number }>> = {
  hidden: { width: 210, height: 32 },
  pill: { width: 280, height: 38 },
  expanded: { width: 420, height: 96 },
  conversation: { width: 520, height: 380 },
};

export interface DisplayGeometryInput {
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly workArea: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly safeAreaInsets?: { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number };
  readonly internal?: boolean;
}

export interface NotchWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly dockedToHardwareNotch: boolean;
  readonly state: NotchState;
}

/**
 * Detects whether a display has a physical MacBook camera housing notch.
 * On macOS built-in Retina displays with a notch, `safeAreaInsets.top > 24` or the menu bar
 * workArea top offset is >= 32px while standard menu bars are 24–25px.
 */
export function hasHardwareNotch(display: DisplayGeometryInput): boolean {
  if (display.safeAreaInsets && display.safeAreaInsets.top > 24) {
    return true;
  }
  const menuBarHeight = display.workArea.y - display.bounds.y;
  if (display.internal !== false && menuBarHeight >= 32) {
    return true;
  }
  return false;
}

/**
 * Computes the exact frameless BrowserWindow bounds for the given NotchState.
 * When a hardware notch is detected, docks flush at `display.bounds.y` so the SVG clip-path
 * merges seamlessly with the physical camera housing.
 */
export function computeNotchBounds(display: DisplayGeometryInput, state: NotchState): NotchWindowBounds {
  const dims = NOTCH_DIMENSIONS[state];
  const docked = hasHardwareNotch(display);
  const x = Math.round(display.bounds.x + (display.bounds.width - dims.width) / 2);
  const y = docked ? display.bounds.y : display.workArea.y + 8;
  return {
    x,
    y,
    width: dims.width,
    height: dims.height,
    dockedToHardwareNotch: docked,
    state,
  };
}

/**
 * Generates an SVG `path(...)` string for the MacBook Notch silhouette with top outward bezel ears
 * (`earRadius`) and rounded bottom corners (`bottomRadius`).
 */
export function buildNotchClipPath(width: number, height: number, earRadius = 10, bottomRadius = 18): string {
  const w = Math.max(60, Math.round(width));
  const h = Math.max(24, Math.round(height));
  const er = Math.min(earRadius, Math.floor(w / 8), Math.floor(h / 3));
  const br = Math.min(bottomRadius, Math.floor(w / 4), Math.floor(h / 2));

  return [
    `M 0 0`,
    `Q ${er} 0 ${er} ${er}`,
    `L ${er} ${h - br}`,
    `Q ${er} ${h} ${er + br} ${h}`,
    `L ${w - er - br} ${h}`,
    `Q ${w - er} ${h} ${w - er} ${h - br}`,
    `L ${w - er} ${er}`,
    `Q ${w - er} 0 ${w} 0`,
    `Z`,
  ].join(' ');
}

/**
 * Determines whether mouse events at `cursor` should be ignored (forwarded through to macOS apps underneath)
 * or captured by the Notch HUD window.
 */
export function shouldForwardMouseEvents(
  cursor: { readonly x: number; readonly y: number },
  interactiveRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null,
  state: NotchState,
): boolean {
  if (state === 'hidden' || !interactiveRect) return true;
  const insideX = cursor.x >= interactiveRect.x && cursor.x <= interactiveRect.x + interactiveRect.width;
  const insideY = cursor.y >= interactiveRect.y && cursor.y <= interactiveRect.y + interactiveRect.height;
  return !(insideX && insideY);
}

/** The summoned Morf HUD's footprint: the open capsule's width (`.aw-capsule[data-open]` is `min(640px, ...)`) and its idle-to-open height. */
export const ZETA_HUD_SIZE: Readonly<{ width: number; height: number }> = { width: 640, height: 64 };

/**
 * The width the notch grows from when it opens and collapses back to when it closes. Narrower than the camera housing of
 * every notched MacBook, so the first and last frames sit hidden behind it and the shape seems to come out of the notch.
 */
export const NOTCH_GROW_FROM_WIDTH = 160;

export interface HudPlacementInput {
  /** `process.platform`; only `darwin` has a notch. */
  readonly platform: string;
  readonly display: DisplayGeometryInput & { readonly scaleFactor: number };
  readonly hud: { readonly width: number; readonly height: number };
}

/**
 * Where the summoned Morf HUD sits. `default` is the stylesheet's placement (bottom centre). `notch` docks the HUD into
 * the camera housing: flush with the display's top edge, over the menu bar, its content starting `inset` below the top
 * (the menu bar's height, which on a notched display is the housing's). `x`/`y` are screen coordinates (DIP) of the HUD's
 * top-left; `top` is `y` relative to the display, which is what the full-display overlay needs (its CSS centres the HUD,
 * whose width changes as it opens). `growFrom` is NOTCH_GROW_FROM_WIDTH.
 */
export type HudPlacement =
  | { readonly anchor: 'default' }
  | { readonly anchor: 'notch'; readonly x: number; readonly y: number; readonly top: number; readonly inset: number; readonly growFrom: number };

/**
 * Electron exposes no safe-area inset (`Display` has none in 44.x), so a notch is read from the menu bar: on a notched
 * built-in display the work area starts about 37px below the display's top, on any other display about 25px. A hidden
 * menu bar (a fullscreen app, auto-hide) reads as no notch and falls back to the default placement.
 */
export function computeHudPlacement({ platform, display, hud }: HudPlacementInput): HudPlacement {
  // Any Mac display: Morf's own notch sits at the top of external monitors too (owner, 2026-11-07).
  if (platform !== 'darwin') return { anchor: 'default' };
  const { bounds, workArea } = display;
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
  const snap = (value: number) => Math.round(value * scale) / scale; // a whole device pixel, so edges stay crisp
  const inset = snap(workArea.y - bounds.y);
  // Taller than the display below the housing: the default placement copes (its content scrolls), this one cannot.
  if (hud.height > bounds.height - inset) return { anchor: 'default' };
  const centred = bounds.x + (bounds.width - hud.width) / 2;
  const x = snap(Math.min(Math.max(centred, bounds.x), bounds.x + Math.max(0, bounds.width - hud.width)));
  return { anchor: 'notch', x, y: snap(bounds.y), top: 0, inset, growFrom: NOTCH_GROW_FROM_WIDTH };
}
