// @ts-nocheck
/**
 * How far the owner has pulled Home's top card in (owner, 2026-10-31: resizable, but only smaller, and always the full
 * width). 0 is the card at its full height; 1 is the most compact it goes, where its spacing has closed up and the
 * greeting is set smaller, with nothing hidden. Kept on this Mac.
 */

const KEY = 'wholestack.home.hero-squeeze.v1';

export const clampSqueeze = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, Math.round(v * 1000) / 1000)) : 0;

/** The squeeze that makes the card `height` tall, given its height at full size and at its most compact. */
export function squeezeFor(height: number, full: number, compact: number): number {
  if (!(full - compact >= 1)) return 0;
  return clampSqueeze((full - height) / (full - compact));
}

export function loadHeroSqueeze(): number {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw === null ? 0 : clampSqueeze(Number(raw));
  } catch {
    return 0;
  }
}

export function saveHeroSqueeze(v: number): void {
  try {
    window.localStorage.setItem(KEY, String(clampSqueeze(v)));
  } catch {
    // Storage blocked: the size holds for this session.
  }
}
