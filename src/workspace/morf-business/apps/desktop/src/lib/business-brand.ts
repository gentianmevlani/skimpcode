/**
 * The owner's own brand on the desktop (owner, 2026-11-15: "we can have the dashboard match their look they already
 * have with logos and everything"). Morf reads it off their website (shared/site-findings.ts); once the owner keeps it,
 * it is part of their business's look (lib/business-look.ts `brand`), so it follows that business like the rest of the
 * look and a sample business never shows it.
 *
 * On the desktop the brand goes over whichever Style is showing, through the tokens every Style's cards already read
 * (--accent, --primary, --on-accent, the glass tint): MacDesktop sets the brand's tones on its board and
 * components/mac-desktop/brand.css maps them for light and dark. The Mac Style keeps its own stylesheet; its cards read
 * the same tokens, so it takes the brand without becoming another Style. Every colour is made readable first: the
 * accent as a fill against the cards, text on it, and the accent as text.
 */
import { useEffect, useMemo, useState } from 'react';

import { isLogoDataUrl, rgbOf, type FontMood, type SiteFindings } from '../../shared/site-findings';
import type { BusinessLook } from './business-look';
import { isHomeFont, type HomeFontId } from './home-font';
import { HOME_LOOK_CHANGED } from './home-look';

export interface BusinessBrand {
  /** The brand's main colour for buttons and highlights (#rrggbb). */
  readonly accent?: string;
  /** A second brand colour; tints the glass cards. */
  readonly secondary?: string;
  /** What their site is painted on (white, cream, black…): the plain desktop is drawn on it, and it says light or dark. */
  readonly paper?: string;
  /** PNG, JPEG, WebP or safe SVG, as a data URL. */
  readonly logo?: string;
  readonly name?: string;
}

/** The brand showing now (written with the rest of the look by lib/business-look.ts putLook). */
export const BRAND_KEY = 'morf.look.brand.v1';
/** Fired on window when the brand showing changes in this window (other windows hear the storage event). */
export const BRAND_CHANGED = 'morf:brand-changed';

const HEX = /^#[0-9a-f]{6}$/i;
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** A brand with every field checked, or null when there is nothing usable in it. */
export function parseBrand(raw: unknown): BusinessBrand | null {
  const r = obj(raw);
  if (!r) return null;
  const accent = typeof r.accent === 'string' && HEX.test(r.accent) ? r.accent.toLowerCase() : undefined;
  const secondary = typeof r.secondary === 'string' && HEX.test(r.secondary) ? r.secondary.toLowerCase() : undefined;
  const logo = isLogoDataUrl(r.logo) ? r.logo : undefined;
  const name = typeof r.name === 'string' && r.name.trim() && r.name.length <= 80 && !r.name.includes('\0') ? r.name.trim() : undefined;
  const paper = typeof r.paper === 'string' && HEX.test(r.paper) ? r.paper.toLowerCase() : undefined;
  if (!accent && !logo && !name) return null;
  return { ...(accent ? { accent } : {}), ...(secondary ? { secondary } : {}), ...(paper ? { paper } : {}), ...(logo ? { logo } : {}), ...(name ? { name } : {}) };
}

const storage = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };
const readRaw = (): string | null => { try { return storage()?.getItem(BRAND_KEY) ?? null; } catch { return null; } };
const parseRaw = (raw: string | null): BusinessBrand | null => { try { return raw ? parseBrand(JSON.parse(raw)) : null; } catch { return null; } };

export const loadBrand = (): BusinessBrand | null => parseRaw(readRaw());

/** Puts a brand on show, or takes it off (null). */
export function saveBrand(brand: BusinessBrand | null): void {
  const checked = brand ? parseBrand(brand) : null;
  try {
    if (checked) storage()?.setItem(BRAND_KEY, JSON.stringify(checked));
    else storage()?.removeItem(BRAND_KEY);
  } catch { /* storage full or blocked: the brand just does not show */ }
  try { window.dispatchEvent(new Event(BRAND_CHANGED)); } catch { /* no window (tests) */ }
}

/** The brand showing now, kept current as the look changes here or in another window. */
export function useBusinessBrand(): BusinessBrand | null {
  const [raw, setRaw] = useState<string | null>(readRaw);
  useEffect(() => {
    const read = () => setRaw(readRaw());
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === BRAND_KEY) read(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener(BRAND_CHANGED, read);
    window.addEventListener(HOME_LOOK_CHANGED, read);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(BRAND_CHANGED, read);
      window.removeEventListener(HOME_LOOK_CHANGED, read);
    };
  }, []);
  return useMemo(() => parseRaw(raw), [raw]);
}

// ── Readable tones ──────────────────────────────────────────────────────────

const toHex = (c: readonly number[]): string => `#${c.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`;
const luminance = (hex: string): number => {
  const [r, g, b] = rgbOf(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const mix = (hex: string, toward: string, k: number): string => { const a = rgbOf(hex), b = rgbOf(toward); return toHex(a.map((c, i) => c + (b[i]! - c) * k)); };
/** The colour, moved toward `toward` only as far as it takes to reach `target` against `surface`. */
const reach = (hex: string, surface: string, target: number, toward: string): string => {
  for (let step = 0; step <= 20; step++) {
    const c = mix(hex, toward, step / 20);
    if (contrast(c, surface) >= target) return c;
  }
  return toward;
};

/** Where the cards sit, roughly: light glass, and dark glass at night. */
export const LIGHT_SURFACE = '#f5f5f7';
export const DARK_SURFACE = '#1c1c1e';

export interface BrandTone {
  /** Buttons and highlights: at least 3:1 against the cards. */
  readonly fill: string;
  /** Text on the fill: white or black, whichever reads (at least 4.5:1). */
  readonly on: string;
  /** The accent as text (links): at least 4.5:1 against the cards. */
  readonly ink: string;
  readonly hover: string;
}

export function brandTone(accent: string, mode: 'light' | 'dark'): BrandTone {
  const surface = mode === 'light' ? LIGHT_SURFACE : DARK_SURFACE;
  const toward = mode === 'light' ? '#000000' : '#ffffff';
  const fill = reach(accent, surface, 3, toward);
  const on = contrast('#ffffff', fill) >= contrast('#000000', fill) ? '#ffffff' : '#000000';
  return { fill, on, ink: reach(accent, surface, 4.5, toward), hover: mix(fill, on === '#ffffff' ? '#000000' : '#ffffff', 0.12) };
}

/** The variables MacDesktop puts on its board; brand.css turns them into the tokens for light and dark. Empty without an accent. */
export function brandVars(brand: BusinessBrand): Record<string, string> {
  if (!brand.accent) return {};
  const vars: Record<string, string> = { '--brand-tint': brand.secondary ?? brand.accent };
  for (const [mode, key] of [['light', 'l'], ['dark', 'd']] as const) {
    const tone = brandTone(brand.accent, mode);
    vars[`--brand-fill-${key}`] = tone.fill;
    vars[`--brand-fill-${key}-rgb`] = rgbOf(tone.fill).join(', ');
    vars[`--brand-on-${key}`] = tone.on;
    vars[`--brand-ink-${key}`] = tone.ink;
    vars[`--brand-hover-${key}`] = tone.hover;
  }
  return vars;
}

// ── The brand's own backdrop ────────────────────────────────────────────────

/** Light or dark, from what the site is painted on: whichever ink reads better on it. */
export const paperMode = (paper: string): 'light' | 'dark' => (contrast(paper, '#000000') >= contrast(paper, '#ffffff') ? 'light' : 'dark');

/**
 * The plain desktop of a business with a site: its paper, with two soft pools of its own colours drifting over it
 * (components/home-widgets/GradientWall.tsx). The pools are the brand's colours let down into the paper, so a cream page
 * stays cream and never turns into a block of orange. Null without a paper.
 */
export function brandWall(brand: BusinessBrand | null): { readonly base: string; readonly a: string; readonly b: string; readonly mode: 'light' | 'dark' } | null {
  if (!brand?.paper) return null;
  const mode = paperMode(brand.paper);
  const strength = mode === 'light' ? 0.38 : 0.5;
  const first = brand.accent ?? brand.secondary;
  const second = brand.secondary ?? brand.accent;
  // No colour of its own: the pools are the paper a shade off, so the desktop still has depth.
  const off = mix(brand.paper, mode === 'light' ? '#000000' : '#ffffff', 0.08);
  return { base: brand.paper, a: first ? mix(brand.paper, first, strength) : off, b: second ? mix(brand.paper, second, strength) : off, mode };
}

// ── The brand look ──────────────────────────────────────────────────────────

/** Web fonts to the nearest face Home has (lib/home-font.ts), by the family's name. */
const FONT_FOR: readonly (readonly [RegExp, HomeFontId])[] = [
  [/^(sf pro rounded|nunito$|quicksand|varela round|comfortaa|m plus rounded|fredoka|baloo)/i, 'rounded'],
  [/^bebas/i, 'bebas'],
  [/^bangers/i, 'bangers'],
  [/^(oswald|anton|barlow condensed|archivo narrow|league gothic|fjalla one|pathway gothic)/i, 'oswald'],
  [/^space grotesk/i, 'grotesk'],
  [/^space mono/i, 'mono'],
  [/^dm sans/i, 'dm-sans'],
  [/^dm serif/i, 'serif'],
  [/^(futura|montserrat|poppins|josefin|raleway|jost|century gothic|questrial|outfit|urbanist|lexend|kumbh)/i, 'futura'],
  [/^(avenir|nunito sans|mulish|muli|figtree|karla)/i, 'avenir'],
  [/^(gill sans|lato|cabin)/i, 'gill'],
  [/^optima/i, 'optima'],
  [/^(roboto$|roboto flex|open sans|source sans|noto sans|pt sans|work sans|ibm plex sans|libre franklin|franklin gothic|public sans|archivo|barlow|rubik|hind)/i, 'helvetica'],
  [/^(inter|geist|manrope|plus jakarta|sora|satoshi|general sans|be vietnam|red hat)/i, 'geist'],
  [/^(didot|bodoni|playfair|prata|abril|cormorant|libre bodoni|cinzel)/i, 'didot'],
  [/^(baskerville|libre baskerville|libre caslon|caslon)/i, 'baskerville'],
  [/^(palatino|garamond|eb garamond|cardo|crimson|spectral)/i, 'palatino'],
  [/^(georgia|pt serif|merriweather|lora|noto serif|droid serif|tinos|domine)/i, 'georgia'],
  [/^(new york|source serif|fraunces|newsreader|literata|young serif)/i, 'new-york'],
  [/^(american typewriter|special elite|courier prime)/i, 'typewriter'],
  [/^(marker felt|permanent marker|caveat|pacifico|lobster|dancing script|amatic|kalam|patrick hand|indie flower|shadows into light|satisfy|great vibes|sacramento)/i, 'marker'],
  [/^chalk/i, 'chalkboard'],
  [/^courier/i, 'courier'],
  [/^(sf mono|menlo|monaco|ibm plex mono|jetbrains mono|roboto mono|fira code|fira mono|source code|inconsolata|ubuntu mono)/i, 'sf-mono'],
];
const MOOD_FONT: Readonly<Record<FontMood, HomeFontId>> = { modern: 'geist', classic: 'new-york', friendly: 'rounded', bold: 'oswald', elegant: 'didot', technical: 'sf-mono' };

/** The Home face closest to the site's own (its headings first), else the one for its mood; null when neither says. */
export function closestHomeFont(families: readonly (string | null | undefined)[], mood: FontMood | null): HomeFontId | null {
  for (const family of families) {
    const name = family?.trim().replace(/^["']+|["']+$/g, '');
    if (!name) continue;
    const hit = FONT_FOR.find(([re]) => re.test(name));
    if (hit && isHomeFont(hit[1])) return hit[1];
  }
  return mood ? MOOD_FONT[mood] : null;
}

/**
 * The brand Morf found, as a brand: its accent (the buttons' colour), a second colour, the logo and the name; and, when
 * `paper` is asked for, what the site is painted on.
 */
export function brandOf(findings: SiteFindings, paper = false): BusinessBrand | null {
  const accent = findings.colors.accent ?? findings.colors.primary ?? undefined;
  const second = [findings.colors.primary, findings.colors.secondary].find((c) => c && c !== accent) ?? undefined;
  return parseBrand({ accent, secondary: second, paper: paper ? findings.paper ?? undefined : undefined, logo: findings.logo ?? undefined, name: findings.name ?? undefined });
}

const fontOf = (findings: SiteFindings, base: BusinessLook): HomeFontId => closestHomeFont([findings.fonts.heading, findings.fonts.body], findings.fonts.mood) ?? base.font;

/**
 * `base` (a look the owner chose) dressed in their brand: its colours, logo and name, and the Home face closest to the
 * site's. The look keeps its own wallpaper and its own light or dark. Keep it with
 * `chooseLook(OWNER_LOOK, brandLook(findings, base))`.
 */
export function brandLook(findings: SiteFindings, base: BusinessLook): BusinessLook {
  const brand = brandOf(findings);
  const { brand: _old, ...rest } = base;
  void _old;
  return { ...rest, font: fontOf(findings, base), ...(brand ? { brand } : {}) };
}

/**
 * The desktop made to look like their site (owner, 2026-11-16: "see if we match the same theme/look to it"): `base`'s
 * cards in their brand, as brandLook, and the desktop itself as the site is: light or dark as its page is, and the plain
 * desktop in place of the look's wallpaper, which HomeView draws on the site's paper in its colours (brandWall). Picking
 * any wallpaper or background afterwards still works, and "None" brings the site's paper back. The same as brandLook
 * when Morf could not tell what the site is painted on.
 */
export function siteLook(findings: SiteFindings, base: BusinessLook): BusinessLook {
  const brand = brandOf(findings, true);
  if (!brand?.paper) return brandLook(findings, base);
  const { brand: _old, ...rest } = base;
  void _old;
  // The Style is the plain Mac glass: a base like Graphite's Tech Bento draws its own purple over the site's colours
  // (real app, 2026-11-17).
  return { ...rest, theme: 'mac', cards: 'mac', background: 'none', deskWall: null, mode: paperMode(brand.paper), font: fontOf(findings, base), brand };
}
