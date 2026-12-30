/**
 * The typeface of Home (owner, 2026-10-26): one choice of faces (bundled and Mac system ones), applied to everything on Home except the
 * clock, which keeps its own faces. The bundled faces ship with the app (public/fonts) and the Mac faces are already on
 * the Mac, so every choice works offline. Kept on this Mac.
 */

export type HomeFontGroup = 'sans' | 'serif' | 'display' | 'mono';
export const HOME_FONT_GROUPS: readonly { id: HomeFontGroup; label: string }[] = [
  { id: 'sans', label: 'Sans' },
  { id: 'serif', label: 'Serif' },
  { id: 'display', label: 'Display & hand' },
  { id: 'mono', label: 'Mono' },
];

/**
 * Bundled faces ship in public/fonts. The "Mac" faces are the ones every Mac already has (owner, 2026-11-09: better font
 * choices), named by stack so a Mac without one falls to the next; nothing is downloaded for them.
 */
export const HOME_FONTS = [
  { id: 'default', label: 'Default', group: 'sans', stack: '' },
  { id: 'geist', label: 'Geist', group: 'sans', stack: "'Geist', system-ui, sans-serif" },
  { id: 'grotesk', label: 'Space Grotesk', group: 'sans', stack: "'Space Grotesk', 'Geist', system-ui, sans-serif" },
  { id: 'dm-sans', label: 'DM Sans', group: 'sans', stack: "'DM Sans Variable', 'Geist', system-ui, sans-serif" },
  { id: 'oswald', label: 'Oswald', group: 'sans', stack: "'Oswald', 'Geist', system-ui, sans-serif" },
  { id: 'avenir', label: 'Avenir Next', group: 'sans', stack: "'Avenir Next', 'Avenir', 'Geist', system-ui, sans-serif" },
  { id: 'helvetica', label: 'Helvetica Neue', group: 'sans', stack: "'Helvetica Neue', Helvetica, 'Geist', system-ui, sans-serif" },
  { id: 'futura', label: 'Futura', group: 'sans', stack: "Futura, 'Avenir Next', 'Geist', system-ui, sans-serif" },
  { id: 'gill', label: 'Gill Sans', group: 'sans', stack: "'Gill Sans', 'Avenir Next', 'Geist', system-ui, sans-serif" },
  { id: 'optima', label: 'Optima', group: 'sans', stack: "Optima, 'Avenir Next', 'Geist', system-ui, sans-serif" },
  { id: 'rounded', label: 'SF Rounded', group: 'sans', stack: "ui-rounded, 'SF Pro Rounded', 'Geist', system-ui, sans-serif" },
  { id: 'serif', label: 'DM Serif', group: 'serif', stack: "'DM Serif Display', Georgia, serif" },
  { id: 'new-york', label: 'New York', group: 'serif', stack: "ui-serif, 'New York', Georgia, serif" },
  { id: 'georgia', label: 'Georgia', group: 'serif', stack: "Georgia, 'Times New Roman', serif" },
  { id: 'baskerville', label: 'Baskerville', group: 'serif', stack: "Baskerville, 'Baskerville Old Face', Georgia, serif" },
  { id: 'didot', label: 'Didot', group: 'serif', stack: "Didot, 'Bodoni 72', Georgia, serif" },
  { id: 'palatino', label: 'Palatino', group: 'serif', stack: "Palatino, 'Palatino Linotype', Georgia, serif" },
  { id: 'bangers', label: 'Bangers', group: 'display', stack: "'Bangers', 'Geist', system-ui, sans-serif" },
  { id: 'bebas', label: 'Bebas Neue', group: 'display', stack: "'Bebas Neue', 'Geist', system-ui, sans-serif" },
  { id: 'typewriter', label: 'American Typewriter', group: 'display', stack: "'American Typewriter', Courier, serif" },
  { id: 'marker', label: 'Marker Felt', group: 'display', stack: "'Marker Felt', 'Chalkboard SE', 'Comic Sans MS', cursive" },
  { id: 'chalkboard', label: 'Chalkboard', group: 'display', stack: "'Chalkboard SE', 'Chalkboard', 'Marker Felt', cursive" },
  { id: 'mono', label: 'Space Mono', group: 'mono', stack: "'Space Mono', 'Geist Mono', ui-monospace, monospace" },
  { id: 'sf-mono', label: 'SF Mono', group: 'mono', stack: "ui-monospace, 'SF Mono', Menlo, monospace" },
  { id: 'courier', label: 'Courier', group: 'mono', stack: "'Courier New', Courier, monospace" },
] as const satisfies readonly { id: string; label: string; group: HomeFontGroup; stack: string }[];
export type HomeFontId = (typeof HOME_FONTS)[number]['id'];

export const DEFAULT_HOME_FONT: HomeFontId = 'default';

export const isHomeFont = (v: unknown): v is HomeFontId => HOME_FONTS.some((f) => f.id === v);

/** The CSS font stack for a choice, or null for Default (Home keeps whatever its theme sets). */
export const homeFontStack = (id: HomeFontId): string | null => HOME_FONTS.find((f) => f.id === id)?.stack || null;

const KEY = 'wholestack.home.font.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStore = (): Store | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

export function loadHomeFont(store: Store | null = defaultStore()): HomeFontId {
  try {
    const v = store?.getItem(KEY);
    return isHomeFont(v) ? v : DEFAULT_HOME_FONT;
  } catch { return DEFAULT_HOME_FONT; }
}

export function saveHomeFont(id: HomeFontId, store: Store | null = defaultStore()): void {
  try { store?.setItem(KEY, id); } catch { /* the choice just does not persist */ }
}
