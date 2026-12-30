/** What SkimpCode puts on the desktop: decision cards while it is a window, or its whole pane when it is the desktop. */
export interface DeskCard { readonly id: string; readonly title: string; readonly detail: string; readonly verb: string; readonly urgent: boolean }
export interface DeskThread { readonly id: string; readonly title: string; readonly where: string; readonly busy: boolean }
/** The pane's own part: missing until someone is signed in and set up, which happens in the main window. */
export interface DeskHome { readonly project: string; readonly today: number; readonly threads: readonly DeskThread[] }
export interface DeskLayerState {
  readonly theme: import('../src/workspace-product/v4/themes').ThemeId; readonly running: number; readonly need: number; readonly cards: readonly DeskCard[];
  readonly home?: DeskHome;
}
/** What a press on the layer, or a shortcut, asks the main window to do. */
export type DeskAct =
  | { readonly op: 'open' | 'dismiss' | 'thread'; readonly id: string }
  | { readonly op: 'page'; readonly page: import('../src/workspace-product/v4/model').V4PageId; /** For Canvas: what to put in its request field. */ readonly prompt?: string; /** For Settings: where to scroll. */ readonly section?: import('../src/workspace-product/v4/model').SettingsSection }
  /** Starts a new chat with what the person typed. */
  | { readonly op: 'ask'; readonly text: string }
  /** Words a button wrote: they wait in the composer to be read, and are not sent. */
  | { readonly op: 'draft'; readonly text: string }
  | { readonly op: 'mode'; readonly mode: import('../src/workspace-product/v4/model').ModeId }
  | { readonly op: 'file'; readonly root: string; readonly path: string; readonly line?: number }
  /** Any dialog but the file picker: its answer is a function, which cannot cross windows. */
  | { readonly op: 'modal'; readonly modal: Exclude<import('../src/workspace-product/v4/modals').V4Modal, { readonly kind: 'open-file' }> }
  /** From the menu bar. */
  | { readonly op: 'menu'; readonly item: 'new' | 'project' | 'shortcuts' | 'setup' | 'updated' }
  | { readonly op: 'window' };
export const DESK_CARDS = 3;
export const DESK_THREADS = 4;
export const DESK_WIDTH = 380;

/** With nothing running and nothing waiting there are no cards at all. */
export const deskHasNews = (s: DeskLayerState | null): s is DeskLayerState => !!s && (s.running > 0 || s.need > 0);

/* ---------- where the pane goes: clear of the icons on the desktop ---------- */
export interface DeskRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export type IconSpot = { readonly x: number; readonly y: number } | null;

/** Finder's `desktop position` list, "x, y, x, y…". Null for an icon Finder arranges itself, which it reports as -1, -1. */
export function parseIconSpots(text: string): IconSpot[] {
  const n = text.trim() ? text.split(',').map(Number) : [];
  if (n.length % 2 || !n.every(Number.isFinite)) return [];
  return Array.from({ length: n.length / 2 }, (_, i) => (n[2 * i] === -1 && n[2 * i + 1] === -1 ? null : { x: n[2 * i]!, y: n[2 * i + 1]! }));
}

/** The space icons take, names included. Arranged icons fill columns from the top right, as Finder fills them. */
export function iconRects(spots: readonly IconSpot[], iconSize: number, area: DeskRect): DeskRect[] {
  // ponytail: a cell is the icon plus room for its name, not Finder's private grid; read the real spacing if a pane ever sits too close.
  const width = iconSize + 64, height = iconSize + 64;
  const perColumn = Math.max(1, Math.floor(area.height / height));
  let sorted = 0;
  return spots.map((spot) => {
    if (spot) return { x: spot.x - width / 2, y: spot.y - height / 2, width, height };
    const i = sorted++;
    return { x: area.x + area.width - (Math.floor(i / perColumn) + 1) * width, y: area.y + (i % perColumn) * height, width, height };
  });
}

const overlap = (a: DeskRect, b: DeskRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** The free spot nearest the top left. With none free, the one that covers least. */
export function placePane(area: DeskRect, size: { readonly width: number; readonly height: number }, icons: readonly DeskRect[]): DeskRect {
  const edge = 24, step = 24;
  const right = Math.max(area.x + edge, area.x + area.width - edge - size.width), bottom = Math.max(area.y + edge, area.y + area.height - edge - size.height);
  let best: DeskRect = { ...size, x: area.x + edge, y: area.y + edge };
  let bestScore = Infinity;
  for (let x = area.x + edge; x <= right; x += step) {
    for (let y = area.y + edge; y <= bottom; y += step) {
      const spot = { x, y, ...size };
      const covered = icons.reduce((sum, icon) => sum + overlap(spot, icon), 0);
      const score = covered * 1e6 + (x - area.x) + (y - area.y);
      if (score < bestScore) { best = spot; bestScore = score; }
    }
  }
  return best;
}

/**
 * Full-screen desktop widget canvas aligned to `area`, leaving an open right-edge strip uncovered for Finder's real
 * desktop folders and files so clicks and drags hit macOS Finder directly.
 */
export function placeDesktopCanvas(
  area: DeskRect,
  icons: readonly DeskRect[],
  opts?: { readonly minRightGutter?: number; readonly maxRightRatio?: number; readonly inset?: number },
): DeskRect {
  const minRightGutter = opts?.minRightGutter ?? 220;
  const maxRightRatio = opts?.maxRightRatio ?? 0.34;
  const inset = opts?.inset ?? 0;
  const areaRight = area.x + area.width;
  const midX = area.x + area.width * 0.5;
  let minIconLeft = Infinity;
  for (const icon of icons) {
    if (
      icon.x < areaRight &&
      icon.x + icon.width / 2 >= midX &&
      icon.y + icon.height > area.y &&
      icon.y < area.y + area.height
    ) {
      if (icon.x < minIconLeft) minIconLeft = icon.x;
    }
  }
  const maxRightGutter = Math.min(
    Math.round(area.width * maxRightRatio),
    Math.max(minRightGutter, area.width - 640),
  );
  const rawGutter = Number.isFinite(minIconLeft)
    ? Math.max(minRightGutter, Math.ceil(areaRight - minIconLeft + 16))
    : minRightGutter;
  const rightGutter = Math.min(rawGutter, maxRightGutter);
  return {
    x: area.x + inset,
    y: area.y + inset,
    width: Math.max(360, area.width - rightGutter - inset * 2),
    height: Math.max(360, area.height - inset * 2),
  };
}
