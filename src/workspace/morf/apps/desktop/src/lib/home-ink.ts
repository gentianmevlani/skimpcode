// @ts-nocheck
/**
 * The colour of Home's text (owner, 2026-10-31): the theme's own ink, or one the owner picks. Every shade of text on
 * Home follows it (headings full strength, secondary and muted text lighter mixes of it). Choosing a theme returns it
 * to the theme's ink. Kept on this Mac.
 */

export const INK_PRESETS = [
  { label: 'Black', color: '#0a0a0a' },
  { label: 'White', color: '#ffffff' },
  { label: 'Graphite', color: '#52525b' },
  { label: 'Blue', color: '#2563eb' },
  { label: 'Navy', color: '#1e3a8a' },
  { label: 'Green', color: '#15803d' },
  { label: 'Purple', color: '#7c3aed' },
  { label: 'Red', color: '#b91c1c' },
] as const;

/** A #rrggbb colour, lowercased, or null for the theme's own ink. */
export const sanitizeInk = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);

const KEY = 'wholestack.home.ink.v1';

export function loadHomeInk(): string | null {
  try {
    return sanitizeInk(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function saveHomeInk(ink: string | null): void {
  try {
    if (ink) window.localStorage.setItem(KEY, ink);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the colour holds for this session.
  }
}
