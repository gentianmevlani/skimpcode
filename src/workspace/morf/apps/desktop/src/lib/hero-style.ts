// @ts-nocheck
/**
 * How the owner has dressed Home's top card: its wallpaper, clock, which parts show, and their own
 * words in place of the greeting. Kept in localStorage; anything unreadable falls back field by field.
 */
import { WALLPAPER_IDS, type WallpaperId } from './hero-wallpapers';

export const CLOCK_STYLES = ['digital', 'analog', 'big', 'lens', 'flip', 'disk', 'off'] as const;
export type ClockStyle = (typeof CLOCK_STYLES)[number];

/** How the digital clock's digits are set: each face uses a font bundled with the app. */
export const CLOCK_FACES = ['extruded', 'thin', 'poster', 'serif', 'mono', 'lcd', 'condensed', 'grotesk', 'outline', 'neon', 'comic'] as const;
export type ClockFace = (typeof CLOCK_FACES)[number];
export const CLOCK_FACE_LABELS: Readonly<Record<ClockFace, string>> = { extruded: '3D', thin: 'Thin', poster: 'Poster', serif: 'Serif', mono: 'Mono', lcd: 'LCD', condensed: 'Tall', grotesk: 'Grotesk', outline: 'Outline', neon: 'Neon', comic: 'Pop' };

/** How the analog clock is drawn (owner, 2026-10-26: several styles, as digital has). */
export const ANALOG_FACES = ['classic', 'minimal', 'numerals', 'bold', 'dots', 'ring'] as const;
export type AnalogFace = (typeof ANALOG_FACES)[number];
export const ANALOG_FACE_LABELS: Readonly<Record<AnalogFace, string>> = { classic: 'Classic', minimal: 'Minimal', numerals: 'Numerals', bold: 'Bold', dots: 'Dots', ring: 'Ring' };

export const HERO_PARTS = ['date', 'greeting', 'lede', 'chips'] as const;
export type HeroPart = (typeof HERO_PARTS)[number];

export const HERO_PART_LABELS: Readonly<Record<HeroPart, string>> = {
  date: 'Date',
  greeting: 'Greeting',
  lede: 'Subtitle',
  // `chips` once toggled the usage counts; those are a widget now, and the card's foot holds the prompt box.
  chips: 'Prompt box',
};

/** How the greeting and Morf's ask sit: one above the other, or side by side. Poster is gone (owner, 2026-11-10: the same
 *  thing as Stacked); a card saved as Poster reads as Stacked. */
export const HERO_LAYOUTS = ['stacked', 'split'] as const;
export type HeroLayout = (typeof HERO_LAYOUTS)[number];
export const HERO_LAYOUT_LABELS: Readonly<Record<HeroLayout, string>> = { stacked: 'Stacked', split: 'Side by side' };

/**
 * Pieces the owner can set into the card, in the order they were turned on: things only the card shows, not copies of the
 * desktop's widgets (owner, 2026-11-10: "maybe metrics, the weather"). Music, Calendar, Social, Notes, Spotify and Apps
 * were the desktop's own widgets again; a card saved with them drops them and keeps the rest.
 */
export const HERO_WIDGET_KINDS = ['weather', 'numbers', 'next-up', 'focus'] as const;
export type HeroWidgetKind = (typeof HERO_WIDGET_KINDS)[number];
export const HERO_WIDGET_LABELS: Readonly<Record<HeroWidgetKind, string>> = { weather: 'Weather', numbers: 'Your numbers', 'next-up': 'Next up', focus: 'Focus timer' };
/** A row of more than this does not fit the card. */
export const HERO_WIDGET_MAX = 4;

export interface HeroStyle {
  readonly wallpaper: WallpaperId;
  readonly layout: HeroLayout;
  /** The pieces shown in the card, in order. */
  readonly widgets: readonly HeroWidgetKind[];
  readonly clock: ClockStyle;
  /** The digits' typeface, for the digital and big clocks. */
  readonly clockFace: ClockFace;
  /** How the analog clock is drawn. */
  readonly analogFace: AnalogFace;
  readonly seconds: boolean;
  /** How large the clock is, in percent of the size it ships at (owner, 2026-11-10). */
  readonly clockSize: number;
  readonly hidden: readonly HeroPart[];
  /** Replaces "Good morning, Name." when set. `{name}` is filled in. */
  readonly title: string;
  /** Replaces the line under the greeting when set. */
  readonly subtitle: string;
  /** 0 to 0.8: how much the wallpaper is darkened under the text. */
  readonly dim: number;
  /** The two colours of the Your colours wallpaper, as #rrggbb. */
  readonly wallA: string;
  readonly wallB: string;
}

export const CLOCK_SIZE = { min: 60, max: 200, step: 5, default: 100 } as const;

/** The two colours the Your colours wallpaper starts with. */
export const DEFAULT_WALL_A = '#3b2a8f';
export const DEFAULT_WALL_B = '#e0568c';
export const DEFAULT_HERO: HeroStyle = Object.freeze({ wallpaper: 'orbit', layout: 'stacked', widgets: [], clock: 'big', clockFace: 'grotesk', analogFace: 'minimal', seconds: false, clockSize: 90, hidden: ['lede'], title: '', subtitle: '', dim: 0.12, wallA: DEFAULT_WALL_A, wallB: DEFAULT_WALL_B });

const hexColor = (v: unknown, fallback: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);

export const MAX_TITLE = 80;
export const MAX_SUBTITLE = 160;

const KEY = 'wholestack.home.hero.v1';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').slice(0, max) : '');

export function normalizeHero(raw: unknown): HeroStyle {
  if (!raw || typeof raw !== 'object') return DEFAULT_HERO;
  const r = raw as Record<string, unknown>;
  const dim = typeof r.dim === 'number' && Number.isFinite(r.dim) ? Math.min(0.8, Math.max(0, r.dim)) : DEFAULT_HERO.dim;
  return {
    // Nothing saved gets the shipped look; a wallpaper that no longer exists (or was never one) reads as Plain.
    wallpaper: (WALLPAPER_IDS as readonly unknown[]).includes(r.wallpaper) ? (r.wallpaper as WallpaperId) : r.wallpaper === undefined ? DEFAULT_HERO.wallpaper : 'none',
    layout: (HERO_LAYOUTS as readonly unknown[]).includes(r.layout) ? (r.layout as HeroLayout) : DEFAULT_HERO.layout,
    widgets: Array.isArray(r.widgets) ? [...new Set((r.widgets as unknown[]).filter((w): w is HeroWidgetKind => (HERO_WIDGET_KINDS as readonly unknown[]).includes(w)))].slice(0, HERO_WIDGET_MAX) : [],
    clock: (CLOCK_STYLES as readonly unknown[]).includes(r.clock) ? (r.clock as ClockStyle) : DEFAULT_HERO.clock,
    clockFace: (CLOCK_FACES as readonly unknown[]).includes(r.clockFace) ? (r.clockFace as ClockFace) : DEFAULT_HERO.clockFace,
    analogFace: (ANALOG_FACES as readonly unknown[]).includes(r.analogFace) ? (r.analogFace as AnalogFace) : DEFAULT_HERO.analogFace,
    seconds: typeof r.seconds === 'boolean' ? r.seconds : DEFAULT_HERO.seconds,
    clockSize: typeof r.clockSize === 'number' && Number.isFinite(r.clockSize) ? Math.min(CLOCK_SIZE.max, Math.max(CLOCK_SIZE.min, Math.round(r.clockSize))) : CLOCK_SIZE.default,
    hidden: Array.isArray(r.hidden) ? HERO_PARTS.filter((p) => (r.hidden as unknown[]).includes(p)) : [],
    title: text(r.title, MAX_TITLE),
    subtitle: text(r.subtitle, MAX_SUBTITLE),
    dim,
    wallA: hexColor(r.wallA, DEFAULT_WALL_A),
    wallB: hexColor(r.wallB, DEFAULT_WALL_B),
  };
}

/** The owner's title with `{name}` filled in (and dropped cleanly when there is no name). */
export function heroTitle(template: string, name: string | null): string {
  return template.replace(/\s*,?\s*\{name\}/g, (m) => (name ? m.replace('{name}', name) : '')).trim();
}

export function loadHero(): HeroStyle {
  try {
    const raw = window.localStorage.getItem(KEY);
    return normalizeHero(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_HERO;
  }
}

export function saveHero(style: HeroStyle): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(style));
  } catch {
    // Storage blocked: the card still holds for this session.
  }
}
