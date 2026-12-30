/**
 * What desktop mode draws behind itself and behind its top card. Its own choices, apart from the window's: until one is
 * made here, the Mac's wallpaper shows through.
 */
import { isBackgroundId, type BackgroundId } from '../../../workspace/morf/apps/desktop/src/lib/home-backgrounds';
import { WALLPAPER_IDS, type WallpaperId } from '../../../workspace/morf/apps/desktop/src/lib/hero-wallpapers';

export interface DeskLook {
  readonly background: BackgroundId;
  /** One of the top card's wallpapers behind the whole desktop, in place of a background. */
  readonly wall: WallpaperId | null;
  /** The top card's own wallpaper. */
  readonly card: WallpaperId;
}
const KEY = 'skimp.desktop.look.v1';
const isWall = (v: unknown): v is WallpaperId => (WALLPAPER_IDS as readonly unknown[]).includes(v);

export function loadDeskLook(): DeskLook {
  let raw: Partial<Record<keyof DeskLook, unknown>> = {};
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch { /* unreadable: the plain desktop */ }
  return { background: isBackgroundId(raw.background) ? raw.background : 'none', wall: isWall(raw.wall) && raw.wall !== 'none' ? raw.wall : null, card: isWall(raw.card) ? raw.card : 'none' };
}
export function saveDeskLook(look: DeskLook): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    // Storage blocked: the look holds for this session.
  }
}
