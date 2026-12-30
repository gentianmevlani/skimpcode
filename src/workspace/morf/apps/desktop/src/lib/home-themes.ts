// @ts-nocheck
/**
 * Home themes, curated (owner, 2026-10-24: calm and polished over many near-alike looks). Each is one
 * package for Home: page and card colours, fonts, corners, card treatment, widget style, a background
 * shader, and the top card's wallpaper and clock. Three are Home's own (Graphite, Paper, Midnight);
 * three are Studio's showcase families (Editorial, Atelier, Immersive) so Home can match a build.
 * The ops-dashboard families (Precision, Command, Signal) read alike on Home and are left to Studio.
 *
 * Colours, fonts and radii are read from each family's DesignDNA token foundation
 * (`@wholestack/design-dna/families`), so a theme here matches what Studio builds in that family.
 * The family's name, summary and foundation are restated in SHOWCASE below because the showcase
 * registry imports `@wholestack/contracts`, which needs node:crypto and cannot load in the
 * renderer; tests/home-themes.test.ts fails if that table drifts from the registry. The rest
 * (shader, wallpaper, card treatment) is Home's own art direction for the family.
 *
 * Fonts: the foundations name web fonts the desktop does not bundle (Playfair Display, Nunito...).
 * Each stack keeps the family's font first and adds the closest face that is here (DM Serif
 * Display, the system rounded face, Geist), so Home looks right without a download.
 */
import { getFamily } from '../../../../packages/design-dna/src/families/registry';

import type { BackgroundId, ShaderPalette } from './home-backgrounds';
import type { ClockStyle } from './hero-style';
import type { WallpaperId } from './hero-wallpapers';

export const HOME_THEME_IDS = ['wholestack', 'graphite', 'paper', 'midnight', 'editorial', 'atelier', 'immersive', 'tech-bento', 'mac', 'clean'] as const;
export type HomeThemeId = (typeof HOME_THEME_IDS)[number];
type OwnThemeId = 'graphite' | 'paper' | 'midnight' | 'tech-bento' | 'mac' | 'clean';
type FamilyThemeId = Exclude<HomeThemeId, 'wholestack' | OwnThemeId>;
/** The widget dressing a theme starts with (lib/home-widget-style); the owner can change it after. */
export type ThemeWidgetStyle = 'color' | 'noir' | 'classic' | 'mac';

/** How cards are drawn: hairline rules, an ink rule on top, a soft lift, a lit console edge, frosted glass, or the Mac's liquid glass (blur, lit edges, outer glow). */
export type CardTreatment = 'hairline' | 'rule' | 'soft' | 'console' | 'glass' | 'mac';

interface Direction {
  readonly shader: BackgroundId;
  readonly wallpaper: WallpaperId;
  readonly clock: ClockStyle;
  readonly card: CardTreatment;
  /** Corner radius of the largest cards, in px; smaller corners scale from it. */
  readonly radius: number;
  /** Numbers in widgets: the display face or tabular mono. */
  readonly figures: 'display' | 'mono';
  /** Small labels: as written, uppercase tracked, or small caps. */
  readonly labels: 'plain' | 'upper' | 'small-caps';
  readonly widgets: ThemeWidgetStyle;
}

/** Mirrors `getShowcaseFamily(id)` (label, summary, tokenFoundationId); checked by tests/home-themes.test.ts. */
export const SHOWCASE: Readonly<Record<FamilyThemeId, { readonly label: string; readonly summary: string; readonly tokenFoundationId: string }>> = {
  editorial: { label: 'Editorial', summary: 'Brand-forward composition led by typography, narrative, and imagery.', tokenFoundationId: 'magazine-grid' },
  atelier: { label: 'Atelier', summary: 'Warm, crafted business software centered on people and service rituals.', tokenFoundationId: 'folio-paper' },
  immersive: { label: 'Immersive', summary: 'Visual, product-led experiences with cinematic but usable composition.', tokenFoundationId: 'frosted-indigo' },
};

const DIRECTION: Readonly<Record<FamilyThemeId, Direction>> = {
  editorial: { shader: 'none', wallpaper: 'none', clock: 'analog', card: 'rule', radius: 0, figures: 'display', labels: 'small-caps', widgets: 'classic' },
  atelier: { shader: 'none', wallpaper: 'none', clock: 'analog', card: 'soft', radius: 22, figures: 'display', labels: 'plain', widgets: 'classic' },
  immersive: { shader: 'aurora', wallpaper: 'none', clock: 'big', card: 'glass', radius: 24, figures: 'display', labels: 'plain', widgets: 'color' },
};

/** Bundled or system faces standing in for the foundations' web fonts. */
const STAND_INS: Readonly<Record<string, string>> = {
  'Playfair Display': "'DM Serif Display', ui-serif, 'New York'",
  Nunito: "ui-rounded, 'SF Pro Rounded'",
  'Plus Jakarta Sans': "'Geist'",
  'Readex Pro': "'Geist'",
  'JetBrains Mono': "'Geist Mono'",
  'Space Mono': "'Geist Mono'",
  'Space Grotesk': "'Geist Mono'",
};

/** The family's stack with the nearest available face right after its first choice. */
export function withStandIn(stack: string): string {
  const first = stack.split(',')[0]!.trim().replace(/^['"]|['"]$/g, '');
  const stand = STAND_INS[first];
  return stand ? stack.replace(/^([^,]+),/, `$1, ${stand},`) : stack;
}

export interface HomeTheme {
  readonly id: HomeThemeId;
  readonly label: string;
  readonly summary: string;
  /** The DesignDNA token foundation it reads; null for Morf's own look. */
  readonly foundation: string | null;
  readonly mode: 'light' | 'dark' | null;
  readonly colors: { readonly paper: string; readonly card: string; readonly ink: string; readonly muted: string; readonly line: string; readonly accent: string; readonly onAccent: string } | null;
  readonly fonts: { readonly display: string; readonly body: string; readonly mono: string } | null;
  readonly direction: Direction | null;
}

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};
const triplet = (hex: string) => rgb(hex).join(', ');
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

const WHOLESTACK: HomeTheme = {
  id: 'wholestack',
  label: 'Morf',
  summary: 'The app’s own look: follows Appearance, light or dark. Calm Noir widgets.',
  foundation: null,
  mode: null,
  colors: null,
  fonts: null,
  direction: null,
};

const SANS = "'Geist', -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const MONO = "'Geist Mono', ui-monospace, 'SF Mono', Menlo, monospace";
const SF = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Geist', system-ui, sans-serif";

/** Home's own looks: hand-tuned, quiet, no DesignDNA family behind them. */
const OWN: Readonly<Record<OwnThemeId, HomeTheme>> = {
  'tech-bento': {
    id: 'tech-bento', label: 'Tech Bento', summary: 'Glowing instrument cards, interactive charts, a deploy terminal, and the tools underneath.',
    foundation: null, mode: 'dark',
    colors: { paper: '#07080d', card: '#0b0d15', ink: '#f1f5f9', muted: '#94a3b8', line: 'rgba(255,255,255,0.1)', accent: '#a5b4fc', onAccent: '#07080d' },
    fonts: { display: SANS, body: SANS, mono: MONO },
    direction: { shader: 'none', wallpaper: 'none', clock: 'digital', card: 'console', radius: 24, figures: 'mono', labels: 'plain', widgets: 'noir' },
  },
  mac: {
    id: 'mac', label: 'Mac', summary: 'The desktop as it ships: liquid glass over your wallpaper, SF type, system blue, follows light and dark.',
    foundation: null, mode: 'dark',
    colors: { paper: '#090b13', card: '#1b1d29', ink: '#f5f5f7', muted: '#a8abb8', line: 'rgba(255, 255, 255, 0.16)', accent: '#0a84ff', onAccent: '#ffffff' },
    fonts: { display: SF, body: SF, mono: MONO },
    direction: { shader: 'none', wallpaper: 'none', clock: 'digital', card: 'mac', radius: 28, figures: 'display', labels: 'plain', widgets: 'mac' },
  },
  // Owner, 2026-10-31: all white, black type, blue buttons; a minimal, clean, enterprise look.
  clean: {
    id: 'clean', label: 'Clean', summary: 'All white with black type and blue buttons: minimal, crisp, enterprise.',
    foundation: null, mode: 'light',
    colors: { paper: '#ffffff', card: '#ffffff', ink: '#0a0a0a', muted: '#6b6b6b', line: 'rgba(10, 10, 10, 0.1)', accent: '#2563eb', onAccent: '#ffffff' },
    fonts: { display: SANS, body: SANS, mono: MONO },
    direction: { shader: 'none', wallpaper: 'none', clock: 'digital', card: 'hairline', radius: 12, figures: 'display', labels: 'plain', widgets: 'classic' },
  },
  graphite: {
    id: 'graphite', label: 'Graphite', summary: 'Near-black and quiet: hairline cards, no backdrop, nothing moving.',
    foundation: null, mode: 'dark',
    colors: { paper: '#0b0b0c', card: '#141416', ink: '#ececee', muted: '#8b8b92', line: 'rgba(255, 255, 255, 0.08)', accent: '#e9e9ec', onAccent: '#0b0b0c' },
    fonts: { display: SANS, body: SANS, mono: MONO },
    direction: { shader: 'none', wallpaper: 'none', clock: 'digital', card: 'hairline', radius: 14, figures: 'display', labels: 'plain', widgets: 'noir' },
  },
  paper: {
    id: 'paper', label: 'Paper', summary: 'Warm off-white with a serif voice and soft cards, like a printed page.',
    foundation: null, mode: 'light',
    colors: { paper: '#f3f0e8', card: '#fbf9f4', ink: '#1c1a16', muted: '#6e695f', line: 'rgba(28, 26, 22, 0.1)', accent: '#1c1a16', onAccent: '#fbf9f4' },
    fonts: { display: "'DM Serif Display', ui-serif, 'New York', Georgia, serif", body: SANS, mono: MONO },
    direction: { shader: 'none', wallpaper: 'none', clock: 'analog', card: 'soft', radius: 18, figures: 'display', labels: 'small-caps', widgets: 'classic' },
  },
  midnight: {
    id: 'midnight', label: 'Midnight', summary: 'Deep blue night, faint stars behind glass cards, a cool blue accent.',
    foundation: null, mode: 'dark',
    colors: { paper: '#06090f', card: '#0c1220', ink: '#e5ebf5', muted: '#7d889c', line: 'rgba(160, 190, 255, 0.1)', accent: '#9bbcff', onAccent: '#06101f' },
    fonts: { display: SANS, body: SANS, mono: MONO },
    direction: { shader: 'aurora', wallpaper: 'none', clock: 'big', card: 'glass', radius: 22, figures: 'display', labels: 'plain', widgets: 'noir' },
  },
};

function familyTheme(id: FamilyThemeId): HomeTheme {
  const showcase = SHOWCASE[id];
  const foundation = getFamily(showcase.tokenFoundationId);
  if (!foundation) return { ...WHOLESTACK, id, label: showcase.label };
  const c = foundation.baseTokens.colors as Record<string, string>;
  const t = foundation.typography;
  return {
    id,
    label: showcase.label,
    summary: showcase.summary,
    foundation: showcase.tokenFoundationId,
    mode: luminance(c.paper!) < 0.2 ? 'dark' : 'light',
    colors: { paper: c.paper!, card: c.card ?? c.paper!, ink: c.ink!, muted: c.muted ?? c.ink!, line: c.line ?? 'rgba(0,0,0,.12)', accent: c.accent!, onAccent: c.accentForeground ?? '#ffffff' },
    fonts: { display: withStandIn(t.display), body: withStandIn(t.body), mono: withStandIn(t.mono) },
    direction: DIRECTION[id],
  };
}

export const HOME_THEMES: readonly HomeTheme[] = HOME_THEME_IDS.map((id) => (id === 'wholestack' ? WHOLESTACK : id in OWN ? OWN[id as OwnThemeId] : familyTheme(id as FamilyThemeId)));

export const homeTheme = (id: HomeThemeId): HomeTheme => HOME_THEMES.find((t) => t.id === id) ?? WHOLESTACK;

const STATUS = {
  light: { ok: '#1f8a4c', warn: '#a86412', bad: '#c42b2b' },
  dark: { ok: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
} as const;

/**
 * The CSS custom properties a theme sets on Home's shell. Derived tokens (--fg, --line...) are
 * resolved where they are declared, so every one is restated here, not only the base colours.
 */
export function themeVars(theme: HomeTheme): Record<string, string> {
  if (!theme.colors || !theme.fonts || !theme.direction || !theme.mode) return {};
  const { paper, card, ink, muted, line, accent, onAccent } = theme.colors;
  const dark = theme.mode === 'dark';
  const i = triplet(ink);
  const a = triplet(accent);
  const r = theme.direction.radius;
  const shade = dark ? '0, 0, 0' : i;
  const status = STATUS[theme.mode];
  const shadows: Record<CardTreatment, string> = {
    hairline: 'none',
    rule: 'none',
    soft: `0 1px 2px rgba(${shade}, 0.05), 0 12px 32px -8px rgba(${shade}, 0.14)`,
    console: `inset 0 1px 0 rgba(${a}, 0.18), 0 0 0 1px rgba(${a}, 0.12), 0 10px 30px -12px rgba(0, 0, 0, 0.6)`,
    glass: `inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 24px 60px -20px rgba(0, 0, 0, 0.6)`,
    mac: `inset 1.5px 1.5px 1.5px rgba(255, 255, 255, 0.4), inset -1.5px -1.5px 1.5px rgba(255, 255, 255, 0.2), 0 4px 4px rgba(0, 0, 0, 0.15), 0 0 12px rgba(0, 0, 0, 0.08), 0 0 24px rgba(255, 255, 255, 0.08)`,
  };
  return {
    '--stage': paper,
    '--stage-rgb': triplet(paper),
    '--plate-rgb': triplet(card),
    '--ink-rgb': i,
    '--hi-rgb': dark ? '255, 255, 255' : '0, 0, 0',
    '--void-rgb': dark ? '0, 0, 0' : '255, 255, 255',
    '--shade-rgb': shade,
    '--accent': accent,
    '--accent-rgb': a,
    '--on-accent': onAccent,
    '--fg': ink,
    '--fg-2': `color-mix(in srgb, ${muted} 70%, ${ink})`,
    '--fg-3': muted,
    '--fg-4': `rgba(${i}, 0.4)`,
    '--line': line,
    '--line-soft': `rgba(${i}, 0.07)`,
    '--line-strong': `rgba(${i}, 0.18)`,
    '--line-bright': `rgba(${i}, 0.4)`,
    '--fill-1': `rgba(${i}, 0.03)`,
    '--fill-2': `rgba(${i}, 0.05)`,
    '--fill-3': `rgba(${i}, 0.075)`,
    '--fill-4': `rgba(${i}, 0.11)`,
    '--tint': `rgba(${a}, 0.1)`,
    '--tint-strong': `rgba(${a}, 0.16)`,
    '--ring': `rgba(${a}, 0.4)`,
    '--accent-ink': accent,
    '--primary': accent,
    '--primary-hover': `color-mix(in srgb, ${accent} 85%, ${ink})`,
    '--on-primary': onAccent,
    '--ok': status.ok,
    '--warn': status.warn,
    '--bad': status.bad,
    '--mark': accent,
    '--mark-bg': `rgba(${a}, 0.1)`,
    '--plate': `rgba(${triplet(card)}, 0.96)`,
    '--plate-solid': card,
    '--glass': `rgba(${triplet(card)}, 0.8)`,
    '--well': `rgba(${i}, 0.045)`,
    '--card-shadow': shadows[theme.direction.card],
    '--font-sans': theme.fonts.body,
    '--font-display': theme.fonts.display,
    '--font-mono': theme.fonts.mono,
    '--r-xs': `${Math.round(r * 0.3)}px`,
    '--r-sm': `${Math.round(r * 0.5)}px`,
    '--r-md': `${Math.round(r * 0.75)}px`,
    '--r-lg': `${r}px`,
    '--r-xl': `${Math.round(r * 1.3)}px`,
    '--r-control': r === 0 ? '0px' : '999px',
    '--radius-scale': String(r / 18),
    '--chart-ink': accent,
    // The app's instrument material (styles/instrument.css) paints panels in dark mode from these.
    '--inst-glass-solid': card,
    '--inst-glass': `rgba(${triplet(card)}, ${theme.direction.card === 'mac' ? 0.4 : theme.direction.card === 'glass' ? 0.55 : 0.92})`,
    '--inst-sheen': theme.direction.card === 'glass' || theme.direction.card === 'mac' || theme.direction.card === 'console' ? `linear-gradient(180deg, rgba(${a}, 0.06), transparent 60%)` : 'none',
    '--inst-edge-top': `rgba(${i}, 0.14)`,
    '--inst-edge-mid': `rgba(${i}, 0.06)`,
    '--inst-edge-low': `rgba(${i}, 0.03)`,
    '--inst-well-shadow': `inset 0 0 0 1px ${line}`,
    '--inst-pressed': `inset 0 1px 3px rgba(${shade}, 0.18), inset 0 0 0 1px ${line}`,
  };
}

/** Shader colours for a theme's backdrop: its paper, a mix toward the accent, and the accent lit. */
export function themePalette(theme: HomeTheme): ShaderPalette | null {
  if (!theme.colors) return null;
  const f = (hex: string) => rgb(hex).map((c) => c / 255) as unknown as ShaderPalette['base'];
  const p = rgb(theme.colors.paper);
  const a = rgb(theme.colors.accent);
  const mix = (k: number) => p.map((c, n) => (c * (1 - k) + a[n]! * k) / 255) as unknown as ShaderPalette['base'];
  return { base: f(theme.colors.paper), metal: mix(0.45), highlight: theme.mode === 'dark' ? f(theme.colors.accent) : mix(0.8) };
}

const KEY = 'wholestack.home.theme.v1';

/** The themes the owner can pick from: Morf, Tech Bento, Mac and Clean; the older themes remain retired from Customize. */
export const PICKABLE_THEME_IDS: readonly HomeThemeId[] = ['wholestack', 'tech-bento', 'mac', 'clean'];

export function loadThemeId(): HomeThemeId {
  try {
    const v = window.localStorage.getItem(KEY);
    return (PICKABLE_THEME_IDS as readonly (string | null)[]).includes(v) ? (v as HomeThemeId) : 'mac';
  } catch {
    return 'mac';
  }
}

/** Fired on window when the owner picks another Home theme, so the shell can follow (the Mac desktop's Dock). */
export const HOME_THEME_CHANGED_EVENT = 'wholestack:home-theme-changed';

export function saveThemeId(id: HomeThemeId): void {
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    // Storage blocked: the theme still holds for this session.
  }
  try {
    window.dispatchEvent(new CustomEvent(HOME_THEME_CHANGED_EVENT, { detail: id }));
  } catch {
    /* no window events (tests): nothing listens */
  }
}
