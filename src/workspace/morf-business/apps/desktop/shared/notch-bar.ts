import { hasHardwareNotch } from './notch-geometry.js';
import type { MakeChoice } from './maker-ids.js';

/** Morf at the top of every display: a small black shape that opens under the pointer. Its own IPC identity. */
export const NOTCH_BAR_CHANNELS = {
  /** The page is mounted. */
  ready: 'notch-bar:ready',
  /** The owner clicked it. */
  open: 'notch-bar:open',
  make: 'notch-bar:make',
  /** Main to the page only: rest or open. */
  state: 'notch-bar:state',
  /** Main to the page only: which desktop is showing, Morf's (true) or the owner's own. */
  desk: 'notch-bar:desk',
  /** The workspace dropdown in the notch: open, save as, rename. Main hands it to the desktop's page, which runs it. */
  workspace: 'notch-bar:workspace',
  /** The notch is taking a name (save as, rename): it needs the keyboard and stays open until done (false). */
  keyboard: 'notch-bar:keyboard',
  /** Escape on the open notch: it folds back, as after a click, until the pointer has left it. */
  close: 'notch-bar:close',
} as const;

/** One choice from the notch's workspace dropdown. */
export interface NotchWorkspaceRequest { action: 'open' | 'saveAs' | 'rename'; id?: string; name?: string }
export function parseNotchWorkspaceRequest(raw: unknown): NotchWorkspaceRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.action !== 'open' && r.action !== 'saveAs' && r.action !== 'rename') return null;
  const id = typeof r.id === 'string' && r.id.length <= 60 ? r.id : undefined;
  const name = typeof r.name === 'string' ? r.name.slice(0, 200) : undefined;
  if (r.action === 'open' && !id) return null;
  if (r.action !== 'open' && !name?.trim()) return null;
  return { action: r.action, ...(id ? { id } : {}), ...(name ? { name } : {}) };
}

/** greet: Morf just came back into it; it shows him for a moment and lets the pointer through. */
export type NotchBarState = 'rest' | 'open' | 'greet';

/** The window is always the open size, so opening is only CSS; at rest it ignores the mouse, and the menu bar under it still works. */
/**
 * The notch's window, sized on 2026-11-11 for the workspace dropdown; since 2026-11-15 it holds Morf's peek (NOTCH_BAR_PEEK)
 * with room to spare, and Morf's dock zone (shared/morf-buddy.ts) is still measured from it.
 */
export const NOTCH_BAR_OPEN = { width: 700, height: 279 } as const;
export const NOTCH_BAR_REST_WIDTH = 210;
/**
 * On a MacBook's own screen the camera housing covers the middle of the shape, where there are no pixels: Morf, who lives
 * in the notch (owner, 2026-11-13), sits beside it at rest, in an ear this wide on each side (notch-bar.css).
 */
export const NOTCH_BAR_HARDWARE_EAR = 32;
/** An auto-hidden menu bar leaves no inset to match. */
const REST_HEIGHT_FALLBACK = 32;

interface Rect { x: number; y: number; width: number; height: number }
export interface NotchBarDisplay { id: number; bounds: Rect; workArea: Rect; internal?: boolean }

export const notchBarRestHeight = (d: NotchBarDisplay): number => (d.workArea.y - d.bounds.y) || REST_HEIGHT_FALLBACK;

export function notchBarBounds(d: NotchBarDisplay): Rect {
  return { x: Math.round(d.bounds.x + (d.bounds.width - NOTCH_BAR_OPEN.width) / 2), y: d.bounds.y, ...NOTCH_BAR_OPEN };
}

/** The shape at rest: as wide as the housing, and on a screen with a real notch its ears too, where Morf sits. */
export const notchBarRestWidth = (d: NotchBarDisplay): number => NOTCH_BAR_REST_WIDTH + (hasHardwareNotch(d) ? 2 * NOTCH_BAR_HARDWARE_EAR : 0);

/**
 * How far under the menu bar Morf's antenna tips show at rest, now that no notch is drawn (owner, 2026-11-16): the pointer
 * on them wakes him as well as the menu bar above. Keep in step with the resting .notch-peek__drop in notch-bar.css.
 */
export const NOTCH_BAR_REST_TIP = 14;

/** What wakes it: the place at the top where the notch was, and Morf's antenna tips under it. */
export function notchBarRestRect(d: NotchBarDisplay): Rect {
  const width = notchBarRestWidth(d);
  return { x: Math.round(d.bounds.x + (d.bounds.width - width) / 2), y: d.bounds.y, width, height: notchBarRestHeight(d) + NOTCH_BAR_REST_TIP };
}

/**
 * Open, the makers' fan (2026-11-18) with Morf hanging upside down in its middle (owner, 2026-11-15). This is how wide it is
 * and how far under the shape it reaches: the bubbles' half ellipse (src/notch-bar/notch-fan.ts), his hanging half and room
 * for a pull. Main takes the mouse only over the half ellipse (onNotchFan). Keep in step with notch-bar.css.
 */
export const NOTCH_BAR_PEEK = { width: 678, below: 226 } as const;
/** How long the pointer rests on the notch before it opens, and is off the open peek before it folds (2026-11-18). */
export const NOTCH_BAR_OPEN_DELAY_MS = 120;
export const NOTCH_BAR_CLOSE_DELAY_MS = 240;

/** What the open notch covers: the shape and the peek under it. The pointer leaving it folds the notch back. */
export function notchBarPeekRect(d: NotchBarDisplay): Rect {
  const width = Math.max(NOTCH_BAR_PEEK.width, notchBarRestWidth(d));
  return { x: Math.round(d.bounds.x + (d.bounds.width - width) / 2), y: d.bounds.y, width, height: notchBarRestHeight(d) + NOTCH_BAR_PEEK.below };
}

/** The Mac still receives clicks outside the fan, even in the corners of the transparent window. */
export function onNotchFan(p: { x: number; y: number }, d: NotchBarDisplay): boolean {
  if (inRect(p, notchBarRestRect(d))) return true;
  const r = notchBarPeekRect(d);
  const y = p.y - d.bounds.y - notchBarRestHeight(d);
  return y >= 0 && ((p.x - r.x - r.width / 2) / (r.width / 2)) ** 2 + (y / NOTCH_BAR_PEEK.below) ** 2 <= 1;
}

export const inRect = (p: { x: number; y: number }, r: Rect): boolean => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export interface NotchBarBridge {
  ready(): void;
  open(): void;
  make?(choice: MakeChoice): void;
  onState(listener: (state: NotchBarState) => void): () => void;
  /** Which desktop is showing: Morf's (true) or the owner's own. */
  onDesk?(listener: (morfs: boolean) => void): () => void;
  /** Run a workspace choice on Morf's desktop. */
  workspace?(request: NotchWorkspaceRequest): void;
  /** Take the keyboard and stay open while a name is typed (true), or let go (false). */
  keyboard?(on: boolean): void;
  /** Fold the open notch back (Escape). */
  close?(): void;
}

declare global {
  interface Window { morfNotchBar?: NotchBarBridge }
}
