// @ts-nocheck
/**
 * The typeface of Home (owner, 2026-10-26): one choice of faces (bundled and Mac system ones), applied to everything on Home except the
 * clock, which keeps its own faces. The bundled faces ship with the app (public/fonts) and the Mac faces are already on
 * the Mac, so every choice works offline. Kept on this Mac.
 */

export type HomeFontGroup = 'sans' | 'serif' | 'mono';
export const HOME_FONT_GROUPS: readonly { id: HomeFontGroup; label: string }[] = [
  { id: 'sans', label: 'Sans' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
];

/**
 * Six easy-to-read faces (owner, 2026-12-16: "better readable fonts like 6 of them, remove ones like bebas neue").
 * 'default' is Geist, the app's own bundled face (tokens.css), so it sets nothing; a saved choice no longer listed
 * (such as the old Bebas Neue) falls back to it. The rest ship with every Mac, so all six work offline.
 */
export const HOME_FONTS = [
  { id: 'default', label: 'Geist', group: 'sans', stack: '' },
  { id: 'sf-pro', label: 'SF Pro', group: 'sans', stack: "system-ui, -apple-system, 'SF Pro Text', sans-serif" },
  { id: 'avenir', label: 'Avenir Next', group: 'sans', stack: "'Avenir Next', Avenir, system-ui, sans-serif" },
  { id: 'charter', label: 'Charter', group: 'serif', stack: "Charter, 'Bitstream Charter', Georgia, serif" },
  { id: 'new-york', label: 'New York', group: 'serif', stack: "ui-serif, 'New York', Georgia, serif" },
  { id: 'sf-mono', label: 'SF Mono', group: 'mono', stack: "ui-monospace, 'SF Mono', Menlo, monospace" },
] as const satisfies readonly { id: string; label: string; group: HomeFontGroup; stack: string }[];
export type HomeFontId = (typeof HOME_FONTS)[number]['id'];

export const DEFAULT_HOME_FONT: HomeFontId = 'sf-pro';

/** Fired on window when the font choice changes, so the app shell can follow it. */
export const FONT_EVENT = 'skimpcode-font';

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

/** Whether the person has picked a face, so a theme with its own lettering knows to stand back. */
export function homeFontChosen(store: Store | null = defaultStore()): boolean {
  try { return isHomeFont(store?.getItem(KEY)); } catch { return false; }
}

export function saveHomeFont(id: HomeFontId, store: Store | null = defaultStore()): void {
  try { store?.setItem(KEY, id); } catch { /* the choice just does not persist */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FONT_EVENT));
}

/** Back to the lettering each theme comes with. */
export function clearHomeFont(): void {
  try { localStorage.removeItem(KEY); } catch { /* the choice just stays */ }
  window.dispatchEvent(new Event(FONT_EVENT));
}

/** Text size for the whole app, in percent (Settings › Appearance). The app is set in px, so it scales as one piece. */
export const FONT_SIZE = { min: 85, max: 150, step: 5, default: 95 } as const;
const SIZE_KEY = 'wholestack.home.fontSize.v1';

export function loadFontSize(store: Store | null = defaultStore()): number {
  try {
    const v = Number(store?.getItem(SIZE_KEY));
    return Number.isFinite(v) && v >= FONT_SIZE.min && v <= FONT_SIZE.max ? v : FONT_SIZE.default;
  } catch { return FONT_SIZE.default; }
}

export function saveFontSize(size: number, store: Store | null = defaultStore()): void {
  try { store?.setItem(SIZE_KEY, String(size)); } catch { /* the choice just does not persist */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FONT_EVENT));
}

/** Folds the old "Interface size" (a second percentage on top of this one) into the text size. The caller forgets the old value. */
export function adoptTextScale(scale: number): void {
  if (!Number.isFinite(scale) || scale === 100) return;
  const both = Math.round((loadFontSize() * scale) / 100 / FONT_SIZE.step) * FONT_SIZE.step;
  saveFontSize(Math.min(FONT_SIZE.max, Math.max(FONT_SIZE.min, both)));
}
