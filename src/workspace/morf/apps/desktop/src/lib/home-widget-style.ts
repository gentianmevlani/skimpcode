// @ts-nocheck
/**
 * How Home's widgets are dressed. Color: saturated gradient tiles with a dark glow behind the content, a lit rim and a
 * few glass tiles. Ink: one ink, hairline frames with corner brackets and live diagrams. Classic: the plain plates Home had. Paper, Outline and Midnight (owner, 2026-11-09: different card types) restyle the desktop's cards only. Only the surface changes; every widget keeps its content. The choice
 * is the owner's and kept on this Mac. Noir is retired from the picker (owner, 2026-10-26: too close to Classic); a stored
 * Noir reads as Classic, and the type keeps the name because the theme library still describes it.
 */
import { WIDGET_KINDS, type WidgetKind } from './home-layout';

export const WIDGET_STYLES = [
  { id: 'classic', label: 'Classic', hint: 'The plain plates' },
  { id: 'ink', label: 'Ink', hint: 'Hairline frames, corner brackets' },
  { id: 'bento', label: 'Bento', hint: 'Lit instrument panels on a grid' },
  { id: 'glass', label: 'Glass', hint: 'Frosted liquid glass' },
] as const;
/** Mac is not in the picker: it is the Mac theme's own glass, and choosing a style above replaces it until that theme is chosen again. */
export type WidgetStyle = (typeof WIDGET_STYLES)[number]['id'] | 'noir' | 'mac';
/** Owner, 2026-11-07: the Mac theme's glass is the default look; Ink, Color and Classic stay choices in Edit Widgets. */
export const DEFAULT_WIDGET_STYLE: WidgetStyle = 'mac';

export const isWidgetStyle = (v: unknown): v is WidgetStyle => v === 'mac' || WIDGET_STYLES.some((s) => s.id === v);
/** Studio Home offers only the four above; anything else saved (a cut style, Mac, Noir) reads as Classic. */
export const studioWidgetStyle = (v: unknown): WidgetStyle => (WIDGET_STYLES.some((s) => s.id === v) ? (v as WidgetStyle) : 'classic');

/** The colour family of a tile in the Color style; `glass` is a frosted tile. No tile is lit as a solid highlight. */
export type Tone = 'blue' | 'graph' | 'pink' | 'copper' | 'green' | 'glass';

export const TONES: Readonly<Record<WidgetKind, Tone>> = {
  ...Object.fromEntries(WIDGET_KINDS.map(kind => [kind, 'glass' as const])) as Record<WidgetKind, Tone>,
  'project-memory': 'glass',
  'next-action': 'glass',
  apps: 'blue',
  'project-health': 'green',
  'promise-tracker': 'glass',
  'stack-pulse': 'blue',
  calendar: 'graph',
  launcher: 'glass',
  spotify: 'green',
  music: 'green',
  'feed-stripe': 'glass',
  'feed-posthog': 'glass',
  'feed-sentry': 'glass',
  'feed-resend': 'glass',
  'feed-twilio': 'glass',
  'feed-vercel': 'glass',
};

export const toneOf = (kind: WidgetKind): Tone => TONES[kind] ?? 'glass';

const KEY = 'wholestack.home.widgetStyle.v2';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStore = (): Store | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

export function loadWidgetStyle(store: Store | null = defaultStore()): WidgetStyle {
  try {
    const v = store?.getItem(KEY);
    return isWidgetStyle(v) ? v : DEFAULT_WIDGET_STYLE;
  } catch { return DEFAULT_WIDGET_STYLE; }
}

export function saveWidgetStyle(style: WidgetStyle, store: Store | null = defaultStore()): void {
  try { store?.setItem(KEY, style); } catch { /* the choice just does not persist */ }
}
