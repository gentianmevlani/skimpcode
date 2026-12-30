/**
 * Pure Wallpaper-Surface & Window Geometry (`islx/desktop/window-geometry.ts`).
 *
 * Zero Electron runtime imports so every coordinate and hit-test is 100% unit-testable.
 */

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayMetrics {
  readonly id: number;
  readonly bounds: ScreenRect;
  readonly workArea: ScreenRect;
  readonly scaleFactor: number;
  readonly internal?: boolean;
}

export function pointInRect(pt: { readonly x: number; readonly y: number }, r: ScreenRect): boolean {
  return pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height;
}

export function computeDesktopSurfaceBounds(display: DisplayMetrics): ScreenRect {
  const { x, y, width, height } = display.workArea;
  return { x, y, width, height };
}

export function computeStudioWindowBounds(workArea: ScreenRect): ScreenRect {
  const width = Math.min(workArea.width, Math.max(1320, Math.round(Math.min(1440, workArea.width * 0.86))));
  const height = Math.min(workArea.height, Math.max(840, Math.round(Math.min(920, workArea.height * 0.86))));
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

/** Where the main window was left. If its title bar is no longer in reach, it comes back at that size in the middle of the first screen. */
export function restoreStudioBounds(saved: unknown, workAreas: readonly ScreenRect[]): ScreenRect | null {
  const box = saved as ScreenRect | null | undefined;
  const main = workAreas[0];
  if (!main || !box || ![box.x, box.y, box.width, box.height].every((n) => Number.isFinite(n))) return null;
  const on = workAreas.find((a) =>
    Math.min(box.x + box.width, a.x + a.width) - Math.max(box.x, a.x) >= 160 && box.y >= a.y && box.y <= a.y + a.height - 60);
  const area = on ?? main;
  const width = Math.min(area.width, Math.max(960, Math.round(box.width)));
  const height = Math.min(area.height, Math.max(600, Math.round(box.height)));
  return on
    ? { x: Math.round(box.x), y: Math.round(box.y), width, height }
    : { x: Math.round(main.x + (main.width - width) / 2), y: Math.round(main.y + (main.height - height) / 2), width, height };
}
